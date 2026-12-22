// dicow-turns: see dicow-turns.h.
#include "dicow-turns.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

/** Past the audio's end by less than this is the diarizer's rounding, clamped. */
#define END_SLACK_S 0.5
/** Less voice than this (3 s) in a further window says nothing of the language. */
#define DICOW_LANGUAGE_MIN_FRAMES 150

static bool push(dicow_turns * turns, dicow_turn turn) {
    if (turns->n == turns->cap) {
        size_t       cap   = turns->cap == 0 ? 256 : turns->cap * 2;
        dicow_turn * items = realloc(turns->items, cap * sizeof *items);
        if (items == NULL) return false;
        turns->items = items;
        turns->cap   = cap;
    }
    turns->items[turns->n++] = turn;
    return true;
}

/** One `[speaker, start, end]`; false with `invalid` set when it is not one. */
static bool read_turn(cursor_t * c, dicow_turns * turns) {
    double v[3];
    skip_ws(c);
    if (c->p >= c->end || *c->p++ != '[') return false;
    for (int k = 0; k < 3; k++) {
        skip_ws(c);
        if (!parse_number(c, &v[k])) return false;
        skip_ws(c);
        if (c->p >= c->end) return false;
        char ch = *c->p++;
        if (ch != (k == 2 ? ']' : ',')) return false;
    }
    if (v[0] < 0 || v[0] != floor(v[0]) || v[0] >= DICOW_MAX_SPEAKERS) {
        turns->invalid = "a turn's speaker is an integer from 0 to 63";
        return true;
    }
    if (!(v[1] >= 0) || !(v[2] > v[1])) {
        turns->invalid = "a turn ends after it starts, from 0 s";
        return true;
    }
    if (turns->n >= DICOW_MAX_TURNS) {
        turns->invalid = "too many turns";
        return true;
    }
    if (!push(turns, (dicow_turn) { .speaker = (int) v[0], .start = v[1], .end = v[2] })) {
        turns->invalid = "no memory for the turns";
    }
    return true;
}

bool dicow_turns_hook(const char * key, cursor_t * c, bool * handled, void * user_data) {
    if (strcmp(key, "turns") != 0) return true;
    dicow_turns * turns = user_data;
    *handled            = true;
    turns->present      = true;
    turns->n            = 0;
    turns->invalid      = NULL;
    skip_ws(c);
    if (c->p >= c->end || *c->p != '[') {
        // Not an array (null, a number…): skipped, and refused below.
        turns->invalid = "turns is an array of [speaker, start, end]";
        return skip_value(c, 0);
    }
    c->p++;
    skip_ws(c);
    if (c->p < c->end && *c->p == ']') {
        c->p++;
        return true;
    }
    for (;;) {
        if (!read_turn(c, turns)) return false;
        skip_ws(c);
        if (c->p >= c->end) return false;
        char ch = *c->p++;
        if (ch == ']') return true;
        if (ch != ',') return false;
    }
}

void dicow_turns_free(dicow_turns * turns) {
    free(turns->items);
    memset(turns, 0, sizeof *turns);
}

const char * dicow_turns_check(const dicow_turns * turns, double duration_s) {
    if (!turns->present) return "the request needs the diarizer's turns";
    if (turns->invalid != NULL) return turns->invalid;
    for (size_t i = 0; i < turns->n; i++) {
        if (turns->items[i].start >= duration_s || turns->items[i].end > duration_s + END_SLACK_S) {
            return "a turn lies past the end of the audio";
        }
    }
    return NULL;
}

static int frame_of(double seconds, int n_frames) {
    double f = round(seconds * DICOW_STNO_HZ);
    if (f < 0) return 0;
    if (f > n_frames) return n_frames;
    return (int) f;
}

int dicow_voice_mask(const dicow_turns * turns, int n_frames, uint8_t ** mask, int order[DICOW_MAX_SPEAKERS]) {
    // First appearance of each diarizer speaker, then the voices by it.
    double first[DICOW_MAX_SPEAKERS];
    for (int s = 0; s < DICOW_MAX_SPEAKERS; s++) first[s] = INFINITY;
    for (size_t i = 0; i < turns->n; i++) {
        const dicow_turn * t = &turns->items[i];
        if (t->start < first[t->speaker]) first[t->speaker] = t->start;
    }
    int n_voices = 0;
    for (int s = 0; s < DICOW_MAX_SPEAKERS; s++) {
        if (isfinite(first[s])) order[n_voices++] = s;
    }
    // Stable by first appearance; ties by the diarizer's number.
    for (int i = 1; i < n_voices; i++) {
        int s = order[i];
        int j = i;
        while (j > 0 && first[order[j - 1]] > first[s]) {
            order[j] = order[j - 1];
            j--;
        }
        order[j] = s;
    }
    int voice_of[DICOW_MAX_SPEAKERS];
    for (int k = 0; k < n_voices; k++) voice_of[order[k]] = k;

    *mask = calloc((size_t) (n_voices > 0 ? n_voices : 1) * (size_t) n_frames, 1);
    if (*mask == NULL) return -1;
    for (size_t i = 0; i < turns->n; i++) {
        const dicow_turn * t  = &turns->items[i];
        int                f0 = frame_of(t->start, n_frames);
        int                f1 = frame_of(t->end, n_frames);
        if (f1 > f0) memset(*mask + (size_t) voice_of[t->speaker] * (size_t) n_frames + f0, 1, (size_t) (f1 - f0));
    }
    return n_voices;
}

void dicow_stno(const uint8_t * mask, int n_voices, int n_frames, int voice, float * stno) {
    for (int f = 0; f < n_frames; f++) {
        float target_on     = mask[(size_t) voice * (size_t) n_frames + f] ? 1.0f : 0.0f;
        float others_silent = 1.0f;
        for (int o = 0; o < n_voices; o++) {
            if (o != voice && mask[(size_t) o * (size_t) n_frames + f]) {
                others_silent = 0.0f;
                break;
            }
        }
        float target       = target_on * others_silent;
        stno[4 * f + 0]    = (1.0f - target_on) * others_silent;
        stno[4 * f + 1]    = target;
        stno[4 * f + 2]    = (1.0f - target_on) * (1.0f - others_silent);
        stno[4 * f + 3]    = target_on - target;
    }
}

/** Where any voice speaks, one byte a frame; NULL when out of memory. */
static uint8_t * any_voice(const uint8_t * mask, int n_voices, int n_frames) {
    uint8_t * any = calloc((size_t) (n_frames > 0 ? n_frames : 1), 1);
    if (any == NULL) return NULL;
    for (int v = 0; v < n_voices; v++) {
        for (int f = 0; f < n_frames; f++) any[f] |= mask[(size_t) v * (size_t) n_frames + f];
    }
    return any;
}

int dicow_language_windows(const uint8_t * mask, int n_voices, int n_frames, int from[DICOW_LANGUAGE_WINDOWS]) {
    uint8_t * any = any_voice(mask, n_voices, n_frames);
    if (any == NULL) return -1;
    const int width = n_frames < DICOW_WINDOW_FRAMES ? n_frames : DICOW_WINDOW_FRAMES;
    int       n     = 0;
    while (n < DICOW_LANGUAGE_WINDOWS) {
        // The first window needs a voice, the others enough of one to say something.
        int best = n == 0 ? 0 : DICOW_LANGUAGE_MIN_FRAMES - 1;
        int at   = -1;
        int sum  = 0;
        for (int f = 0; f < n_frames; f++) {
            sum += any[f];
            if (f >= width) sum -= any[f - width];
            const int start = f - width + 1;
            if (start < 0 || sum <= best) continue;
            bool apart = true;
            for (int k = 0; k < n; k++) apart = apart && abs(start - from[k]) >= width;
            if (!apart) continue;
            best = sum;
            at   = start;
        }
        if (at < 0) break;
        from[n++] = at;
    }
    free(any);
    return n;
}

int dicow_language(const float * probabilities, int n_windows, int n, int english) {
    int    best = 0;
    double top  = -INFINITY;
    for (int i = 0; i < n; i++) {
        double sum = 0;
        for (int w = 0; w < n_windows; w++) {
            double p = probabilities[(size_t) w * (size_t) n + i];
            sum += log(fmax(i == english ? p / DICOW_ENGLISH_ODDS : p, 1e-30));
        }
        if (sum > top) {
            top  = sum;
            best = i;
        }
    }
    return best;
}

int dicow_voice_windows(const uint8_t * mask, int n_frames, int voice) {
    const uint8_t * m = mask + (size_t) voice * (size_t) n_frames;
    int             n = 0;
    for (int f = 0; f < n_frames; f += DICOW_WINDOW_FRAMES) {
        int width = n_frames - f < DICOW_WINDOW_FRAMES ? n_frames - f : DICOW_WINDOW_FRAMES;
        if (memchr(m + f, 1, (size_t) width) != NULL) n++;
    }
    return n;
}

double dicow_segment_start(const dicow_turns * turns, int speaker, double start, double end) {
    double first = INFINITY;
    for (size_t i = 0; i < turns->n; i++) {
        const dicow_turn * t = &turns->items[i];
        if (t->speaker == speaker && t->end > start && t->start < end && t->start < first) first = t->start;
    }
    return isfinite(first) && first > start ? first : start;
}
