// The worker's own test (ADR 067): the golden `transcribe` lines with turns
// (packages/engines/src/dicow-native/fixtures), read by the same parser the
// worker uses, and the STNO masks against worker.py's formulas on small
// cases. No model, no Metal: `node apps/desktop/scripts/dicow-worker.mjs
// --test` builds and runs it.
//
//   dicow-turns-test VALID.jsonl INVALID.jsonl LANGUAGE.tsv
#include "dicow-turns.h"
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
    message_t   m;
    dicow_turns turns = { 0 };
    bool        ok    = parse_message(line, len, &m, dicow_turns_hook, &turns);
    if (ok) ok = m.type != NULL && strcmp(m.type, "transcribe") == 0;
    if (ok) ok = dicow_turns_check(&turns, FIXTURE_SECONDS) == NULL;
    dicow_turns_free(&turns);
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

static void test_most_active_window(void) {
    // 100 s (5000 frames): a little speech at 10 s, a lot from 60 s.
    const dicow_turn items[] = { { 0, 10.0, 11.0 }, { 1, 60.0, 95.0 } };
    dicow_turns      turns   = turns_of(items, 2);
    uint8_t *        mask    = NULL;
    int              order[DICOW_MAX_SPEAKERS];
    int              voices  = dicow_voice_mask(&turns, 5000, &mask, order);
    int              from    = dicow_most_active_window(mask, voices, 5000);
    // The earliest 30 s fully inside 60..95 s starts at frame 3000.
    EXPECT(from == 3000, "window from frame 3000, got %d", from);
    free(mask);
    dicow_turns_free(&turns);

    dicow_turns none = { 0 };
    none.present     = true;
    voices           = dicow_voice_mask(&none, 1500, &mask, order);
    EXPECT(voices == 0, "no voice, got %d", voices);
    EXPECT(dicow_most_active_window(mask, voices, 1500) == -1, "no window without a voice");
    free(mask);
}

/** `it<TAB>en=0.46 it=0.42`: the language to choose, then the model's probabilities. */
static void test_language(const char * path) {
    FILE * f = fopen(path, "r");
    if (f == NULL) {
        EXPECT(false, "cannot open %s", path);
        return;
    }
    char line[512];
    int  count = 0;
    while (fgets(line, sizeof line, f) != NULL) {
        char * expected = strtok(line, "\t\n");
        if (expected == NULL) continue;
        const char * names[16];
        float        probabilities[16];
        int          n       = 0;
        int          english = -1;
        for (char * item; n < 16 && (item = strtok(NULL, " \n")) != NULL; n++) {
            char * equals = strchr(item, '=');
            if (equals == NULL) break;
            *equals          = '\0';
            names[n]         = item;
            probabilities[n] = strtof(equals + 1, NULL);
            if (strcmp(item, "en") == 0) english = n;
        }
        EXPECT(n > 0, "no probability for %s", expected);
        if (n == 0) continue;
        int got = dicow_language(probabilities, n, english);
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

int main(int argc, char ** argv) {
    if (argc != 4) {
        fputs("usage: dicow-turns-test VALID.jsonl INVALID.jsonl LANGUAGE.tsv\n", stderr);
        return 2;
    }
    each_line(argv[1], 1);
    each_line(argv[2], 0);
    test_language(argv[3]);
    test_voices_by_first_appearance();
    test_stno_channels();
    test_most_active_window();
    test_voice_windows();
    test_segment_start();
    if (failures > 0) {
        fprintf(stderr, "%d failures\n", failures);
        return 1;
    }
    puts("dicow-turns-test: ok");
    return 0;
}
