// The worker's own test (ADR 067): the golden `transcribe` lines with turns
// and with the user's words (packages/engines/src/dicow-native/fixtures),
// read by the same parser the worker uses, the STNO masks against worker.py's
// formulas on small cases, how many words the prompt keeps, and which lines
// are made of the words only. No model, no Metal: `node apps/desktop/scripts/dicow-worker.mjs
// --test` builds and runs it.
//
//   dicow-turns-test VALID.jsonl INVALID.jsonl LANGUAGE.tsv WINDOWS.tsv
//                    WORDS.jsonl WORDS-INVALID.jsonl LISTED.tsv
#include "dicow-turns.h"
#include "dicow-words.h"
#include "worker-io.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/** The fixtures' audio: one minute. */
#define FIXTURE_SECONDS 60.0

static int failures;

#define EXPECT(cond, ...)                         \
    do {                                          \
        if (!(cond)) {                            \
            failures++;                           \
            fprintf(stderr, "FAIL %s:%d: ", __FILE__, __LINE__); \
            fprintf(stderr, __VA_ARGS__);         \
            fputc('\n', stderr);                  \
        }                                         \
    } while (0)

/** 1: the line parses and its turns pass the check; 0: refused; -1: not a line. */
static int accepted(char * line, size_t len) {
    message_t     m;
    dicow_members members = { 0 };
    bool          ok      = parse_message(line, len, &m, dicow_members_hook, &members);
    if (ok) ok = m.type != NULL && strcmp(m.type, "transcribe") == 0;
    if (ok) ok = dicow_turns_check(&members.turns, FIXTURE_SECONDS) == NULL;
    if (ok) ok = members.words.invalid == NULL;
    dicow_members_free(&members);
    return ok ? 1 : 0;
}

static void each_line(const char * path, int expected) {
    FILE * f = fopen(path, "r");
    if (f == NULL) {
        EXPECT(false, "cannot open %s", path);
        return;
    }
    char * line = NULL;
    size_t cap  = 0;
    ssize_t n;
    int     count = 0;
    while ((n = getline(&line, &cap, f)) > 0) {
        if (line[n - 1] == '\n') line[--n] = '\0';
        if (n == 0) continue;
        char * copy = strdup(line);
        EXPECT(accepted(copy, (size_t) n) == expected, "%s: %s", expected ? "refused" : "accepted", line);
        free(copy);
        count++;
    }
    EXPECT(count > 0, "%s holds no line", path);
    free(line);
    fclose(f);
}

static dicow_turns turns_of(const dicow_turn * items, size_t n) {
    dicow_turns turns = { 0 };
    turns.items       = malloc(n * sizeof *items);
    memcpy(turns.items, items, n * sizeof *items);
    turns.n       = n;
    turns.cap     = n;
    turns.present = true;
    return turns;
}

static void test_voices_by_first_appearance(void) {
    // Diarizer speaker 3 speaks first, then 0: voice 0 is speaker 3.
    const dicow_turn items[] = { { 0, 1.0, 2.0 }, { 3, 0.2, 0.6 }, { 0, 3.0, 3.5 } };
    dicow_turns      turns   = turns_of(items, 3);
    uint8_t *        mask    = NULL;
    int              order[DICOW_MAX_SPEAKERS];
    int              voices  = dicow_voice_mask(&turns, 200, &mask, order);
    EXPECT(voices == 2, "2 voices, got %d", voices);
    EXPECT(order[0] == 3 && order[1] == 0, "order 3, 0, got %d, %d", order[0], order[1]);
    // 0.2 s is frame 10, 0.6 s frame 30 (exclusive).
    EXPECT(mask[9] == 0 && mask[10] == 1 && mask[29] == 1 && mask[30] == 0, "voice 0 on frames 10..29");
    EXPECT(mask[200 + 50] == 1 && mask[200 + 100] == 0 && mask[200 + 150] == 1, "voice 1 on 50..99 and 150..174");
    free(mask);
    dicow_turns_free(&turns);
}

static void test_stno_channels(void) {
    // Voice 0 alone on 0..9, both on 10..19, voice 1 alone on 20..29, nobody on 30..39.
    const dicow_turn items[] = { { 0, 0.0, 0.4 }, { 1, 0.2, 0.6 } };
    dicow_turns      turns   = turns_of(items, 2);
    uint8_t *        mask    = NULL;
    int              order[DICOW_MAX_SPEAKERS];
    int              voices  = dicow_voice_mask(&turns, 40, &mask, order);
    float            stno[4 * 40];
    dicow_stno(mask, voices, 40, 0, stno);
    const float expect[4][4] = {
        { 0, 1, 0, 0 },  // target alone
        { 0, 0, 0, 1 },  // overlap
        { 0, 0, 1, 0 },  // non-target
        { 1, 0, 0, 0 },  // silence
    };
    for (int part = 0; part < 4; part++) {
        int f = part * 10 + 5;
        for (int ch = 0; ch < 4; ch++) {
            EXPECT(stno[4 * f + ch] == expect[part][ch], "frame %d channel %d is %g", f, ch, stno[4 * f + ch]);
        }
    }
    // Every frame sums to one channel.
    for (int f = 0; f < 40; f++) {
        float sum = stno[4 * f] + stno[4 * f + 1] + stno[4 * f + 2] + stno[4 * f + 3];
        EXPECT(fabsf(sum - 1.0f) < 1e-6f, "frame %d sums to %g", f, sum);
    }
    free(mask);
    dicow_turns_free(&turns);
}

/** `100<TAB>10-11 60-95<TAB>60`: the recording's seconds, where a voice speaks, where the windows start. */
static void test_language_windows(const char * path) {
    FILE * f = fopen(path, "r");
    if (f == NULL) {
        EXPECT(false, "cannot open %s", path);
        return;
    }
    char line[512];
    int  count = 0;
    while (fgets(line, sizeof line, f) != NULL) {
        line[strcspn(line, "\n")] = '\0';
        char * rest    = line;
        char * seconds = strsep(&rest, "\t");
        char * spans   = strsep(&rest, "\t");
        if (spans == NULL || rest == NULL) {
            EXPECT(false, "line %d is not three columns", count + 1);
            continue;
        }
        const int n_frames = (int) lround(strtod(seconds, NULL) * DICOW_STNO_HZ);
        // Two voices in turn: the windows count any of them.
        uint8_t * mask  = calloc(2 * (size_t) n_frames, 1);
        int       voice = 0;
        for (char * span; (span = strsep(&spans, " ")) != NULL;) {
            double start = 0, end = 0;
            if (sscanf(span, "%lf-%lf", &start, &end) != 2) continue;
            for (int k = (int) lround(start * DICOW_STNO_HZ); k < (int) lround(end * DICOW_STNO_HZ); k++) {
                mask[(size_t) voice * (size_t) n_frames + (size_t) k] = 1;
            }
            voice = 1 - voice;
        }
        int  from[DICOW_LANGUAGE_WINDOWS];
        int  n        = dicow_language_windows(mask, 2, n_frames, from);
        char got[128] = "";
        for (int k = 0; k < n; k++) {
            snprintf(got + strlen(got), sizeof got - strlen(got), "%s%g", k > 0 ? " " : "", (double) from[k] / DICOW_STNO_HZ);
        }
        EXPECT(strcmp(got, rest) == 0, "line %d: windows at \"%s\", got \"%s\"", count + 1, rest, got);
        free(mask);
        count++;
    }
    EXPECT(count > 0, "%s holds no line", path);
    fclose(f);
}

/** `it<TAB>en=0.46 it=0.42`: the language to choose, then the model's probabilities, one column a window. */
static void test_language(const char * path) {
    FILE * f = fopen(path, "r");
    if (f == NULL) {
        EXPECT(false, "cannot open %s", path);
        return;
    }
    char line[512];
    int  count = 0;
    while (fgets(line, sizeof line, f) != NULL) {
        line[strcspn(line, "\n")] = '\0';
        char *       rest     = line;
        const char * expected = strsep(&rest, "\t");
        const char * names[8];
        float        probabilities[DICOW_LANGUAGE_WINDOWS * 8];
        int          n = 0, windows = 0, english = -1;
        for (char * window; windows < DICOW_LANGUAGE_WINDOWS && (window = strsep(&rest, "\t")) != NULL; windows++) {
            int k = 0;
            for (char * item; k < 8 && (item = strsep(&window, " ")) != NULL; k++) {
                const char * name = strsep(&item, "=");
                if (item == NULL) break;
                if (windows == 0) names[k] = name;
                EXPECT(strcmp(names[k], name) == 0, "line %d: a window lists other languages", count + 1);
                probabilities[windows * n + k] = strtof(item, NULL);
                if (strcmp(name, "en") == 0) english = k;
            }
            if (windows == 0) n = k;
        }
        EXPECT(n > 0, "line %d holds no probability", count + 1);
        if (n == 0) continue;
        int got = dicow_language(probabilities, windows, n, english);
        EXPECT(strcmp(names[got], expected) == 0, "line %d: %s, got %s", count + 1, expected, names[got]);
        count++;
    }
    EXPECT(count > 0, "%s holds no line", path);
    fclose(f);
}

static void test_voice_windows(void) {
    // Voice 0 in the first and last block, the last one short; voice 1 across two.
    const dicow_turn items[] = { { 0, 1.0, 2.0 }, { 1, 29.0, 31.0 }, { 0, 61.0, 62.0 } };
    dicow_turns      turns   = turns_of(items, 3);
    uint8_t *        mask    = NULL;
    int              order[DICOW_MAX_SPEAKERS];
    dicow_voice_mask(&turns, 3200, &mask, order);
    int first  = dicow_voice_windows(mask, 3200, 0);
    int second = dicow_voice_windows(mask, 3200, 1);
    EXPECT(first == 2, "voice 0 speaks in 2 blocks, got %d", first);
    EXPECT(second == 2, "voice 1 speaks in 2 blocks, got %d", second);
    free(mask);
    dicow_turns_free(&turns);
}

static void test_segment_start(void) {
    // Two voices in one 10.6 s window: voice 1 enters at 6.143 s, yet the
    // model opens both segments at <|0.00|>.
    const dicow_turn items[] = { { 0, 0.6, 5.543 }, { 1, 6.143, 10.017 } };
    dicow_turns      turns   = turns_of(items, 2);
    double           s0      = dicow_segment_start(&turns, 0, 0.0, 5.5);
    double           s1      = dicow_segment_start(&turns, 1, 0.0, 9.76);
    EXPECT(s0 == 0.6, "voice 0 starts at 0.6 s, got %.3f", s0);
    EXPECT(s1 == 6.143, "voice 1 starts at 6.143 s, got %.3f", s1);
    // Never earlier than the model's start, and unchanged without a turn.
    double later = dicow_segment_start(&turns, 1, 7.0, 9.0);
    EXPECT(later == 7.0, "a start inside the turn stays, got %.3f", later);
    double none = dicow_segment_start(&turns, 1, 0.0, 5.0);
    EXPECT(none == 0.0, "no overlapping turn: unchanged, got %.3f", none);
    dicow_turns_free(&turns);
}

/** A stand-in tokenizer: one token per four bytes, and a leading space. */
static int fake_tokens(const char * word, void * user_data) {
    (void) user_data;
    return 1 + (int) strlen(word) / 4;
}

static void test_words_fit(void) {
    const char * words[] = { "Sondine", "Localify", "Ada Lovelace", "Kubernetes" };
    int          used    = 0;
    // 2 + 3 + 4 + 3 tokens.
    size_t kept = dicow_words_fit(words, 4, fake_tokens, NULL, 12, &used);
    EXPECT(kept == 4 && used == 12, "all four in 12 tokens, got %zu in %d", kept, used);
    kept = dicow_words_fit(words, 4, fake_tokens, NULL, 8, &used);
    EXPECT(kept == 2 && used == 5, "the third does not fit, nor any after it: got %zu in %d", kept, used);
    kept = dicow_words_fit(words, 4, fake_tokens, NULL, 1, &used);
    EXPECT(kept == 0 && used == 0, "none fits in 1 token, got %zu in %d", kept, used);
    // The study's 500 words never pass the prompt's room.
    const char * many[DICOW_MAX_WORDS];
    for (int k = 0; k < DICOW_MAX_WORDS; k++) many[k] = "Kubernetes";
    kept = dicow_words_fit(many, DICOW_MAX_WORDS, fake_tokens, NULL, DICOW_PROMPT_TOKENS, &used);
    EXPECT(kept == 74 && used == 222, "74 words of 3 tokens in 223, got %zu in %d", kept, used);
}

static void test_hollow(void) {
    // The cases the hollow line is for: 21 tokens for 26.3 s, 6 for 13.1 s.
    EXPECT(dicow_line_hollow(31.4, 57.7, 21), "21 tokens in 26.3 s is hollow");
    EXPECT(dicow_line_hollow(6.4, 19.5, 8), "8 tokens in 13.1 s is hollow");
    EXPECT(!dicow_line_hollow(0.0, 26.3, 60), "60 tokens in 26.3 s is speech");
    EXPECT(!dicow_line_hollow(0.0, 3.9, 1), "a line under 4 s is never hollow");
    EXPECT(dicow_line_hollow(0.0, 4.0, 5), "5 tokens in 4 s is hollow");
    EXPECT(!dicow_line_hollow(0.0, 4.0, 6), "6 tokens in 4 s is not");
}

static void test_uncovered(void) {
    // Voice 7 speaks 0-10, then 10.4-24 (one stretch: 0.4 s of silence), then 30-31; voice 2 speaks 40-60.
    dicow_turn  items[] = { { 7, 10.4, 24.0 }, { 7, 0.0, 10.0 }, { 2, 40.0, 60.0 }, { 7, 30.0, 31.0 } };
    dicow_turns turns   = { items, 4, 4, true, NULL };
    double      out[8];
    // Lines for 0-3.5 and 18-24: the name that stops the voice, then 14.5 s of nothing.
    const double lines[] = { 18.0, 24.0, 0.0, 3.5 };
    EXPECT(dicow_uncovered(&turns, 7, lines, 2, out, 4) == 1, "one stretch left uncovered");
    EXPECT(out[0] == 3.5 && out[1] == 18.0, "3.5 to 18.0, not %.2f to %.2f", out[0], out[1]);
    // 1 s at 30-31 is under 2 s; a line that ends 1.9 s before the stretch's end leaves too little.
    const double near[] = { 0.0, 22.1 };
    EXPECT(dicow_uncovered(&turns, 7, near, 1, out, 4) == 0, "1.9 s at the end is under 2 s");
    const double end[] = { 0.0, 22.0 };
    EXPECT(dicow_uncovered(&turns, 7, end, 1, out, 4) == 1 && out[0] == 22.0 && out[1] == 24.0, "2 s at the end is");
    // A voice with no line: each stretch of 0.3 s or more.
    EXPECT(dicow_uncovered(&turns, 7, NULL, 0, out, 4) == 2, "a voice with no line: both its stretches");
    EXPECT(out[0] == 0.0 && out[1] == 24.0 && out[2] == 30.0 && out[3] == 31.0, "0-24 and 30-31");
    dicow_turn  trace[] = { { 0, 0.1, 0.35 } };
    dicow_turns short_turns = { trace, 1, 1, true, NULL };
    EXPECT(dicow_uncovered(&short_turns, 0, NULL, 0, out, 4) == 0, "0.25 s with no line is too short");
    // Lines of another voice cover nothing of this one; more stretches than room are still counted.
    EXPECT(dicow_uncovered(&turns, 2, NULL, 0, out, 0) == 1, "counted without room");
    const double gaps[] = { 2.0, 4.0, 6.5, 8.0, 12.0, 13.0 };
    EXPECT(dicow_uncovered(&turns, 7, gaps, 3, out, 4) == 4, "0-2, 4-6.5, 8-12, 13-24: %ld",
           dicow_uncovered(&turns, 7, gaps, 3, out, 4));
}

/** `TEXT<TAB>WORD|WORD…<TAB>COUNT`, `-` for no word. */
static void test_words_listed(const char * path) {
    FILE * f = fopen(path, "r");
    if (f == NULL) {
        EXPECT(false, "cannot open %s", path);
        return;
    }
    char line[1024];
    int  count = 0;
    while (fgets(line, sizeof line, f) != NULL) {
        line[strcspn(line, "\n")] = '\0';
        char * rest  = line;
        char * text  = strsep(&rest, "\t");
        char * list  = strsep(&rest, "\t");
        if (list == NULL || rest == NULL) {
            EXPECT(false, "line %d is not three columns", count + 1);
            continue;
        }
        const char * words[16];
        size_t       n = 0;
        if (strcmp(list, "-") != 0) {
            for (char * w; (w = strsep(&list, "|")) != NULL && n < 16;) words[n++] = w;
        }
        int expected = atoi(rest);
        int got      = dicow_words_listed(text, words, n);
        EXPECT(got == expected, "« %s »: %d words of the list, got %d", text, expected, got);
        count++;
    }
    EXPECT(count > 0, "%s holds no line", path);
    fclose(f);
}

int main(int argc, char ** argv) {
    if (argc != 8) {
        fputs("usage: dicow-turns-test VALID.jsonl INVALID.jsonl LANGUAGE.tsv WINDOWS.tsv WORDS.jsonl WORDS-INVALID.jsonl "
              "LISTED.tsv\n",
              stderr);
        return 2;
    }
    each_line(argv[1], 1);
    each_line(argv[2], 0);
    each_line(argv[5], 1);
    each_line(argv[6], 0);
    test_words_fit();
    test_words_listed(argv[7]);
    test_hollow();
    test_uncovered();
    test_language(argv[3]);
    test_language_windows(argv[4]);
    test_voices_by_first_appearance();
    test_stno_channels();
    test_voice_windows();
    test_segment_start();
    if (failures > 0) {
        fprintf(stderr, "%d failures\n", failures);
        return 1;
    }
    puts("dicow-turns-test: ok");
    return 0;
}
