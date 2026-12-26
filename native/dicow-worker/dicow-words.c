// dicow-words: see dicow-words.h.
#include "dicow-words.h"

#include <stdint.h>
#include <stdlib.h>
#include <string.h>

static bool push_word(dicow_words * words, const char * word) {
    if (words->n == words->cap) {
        size_t        cap   = words->cap == 0 ? 32 : words->cap * 2;
        const char ** items = realloc(words->items, cap * sizeof *items);
        if (items == NULL) return false;
        words->items = items;
        words->cap   = cap;
    }
    words->items[words->n++] = word;
    return true;
}

/** `"words": [...]`, into `words`; false only when the line is not JSON. */
static bool read_words(cursor_t * c, dicow_words * words) {
    words->present = true;
    words->n       = 0;
    words->invalid = NULL;
    skip_ws(c);
    if (c->p >= c->end || *c->p != '[') {
        words->invalid = "words is an array of strings";
        return skip_value(c, 0);
    }
    c->p++;
    skip_ws(c);
    if (c->p < c->end && *c->p == ']') {
        c->p++;
        return true;
    }
    for (;;) {
        skip_ws(c);
        if (c->p >= c->end) return false;
        if (*c->p != '"') {
            words->invalid = "words is an array of strings";
            if (!skip_value(c, 0)) return false;
        } else {
            c->p++;
            char * text = NULL;
            size_t len  = 0;
            if (!parse_string(c, &text, &len)) return false;
            if (len == 0 || len > DICOW_MAX_WORD_BYTES) {
                words->invalid = "a word holds 1 to 100 bytes";
            } else if (words->n >= DICOW_MAX_WORDS) {
                words->invalid = "words holds at most 500 words";
            } else if (!push_word(words, text)) {
                words->invalid = "no memory for the words";
            }
        }
        skip_ws(c);
        if (c->p >= c->end) return false;
        char ch = *c->p++;
        if (ch == ']') return true;
        if (ch != ',') return false;
    }
}

bool dicow_members_hook(const char * key, cursor_t * c, bool * handled, void * user_data) {
    dicow_members * members = user_data;
    if (strcmp(key, "words") != 0) return dicow_turns_hook(key, c, handled, &members->turns);
    *handled = true;
    return read_words(c, &members->words);
}

void dicow_members_free(dicow_members * members) {
    dicow_turns_free(&members->turns);
    free(members->words.items);
    memset(&members->words, 0, sizeof members->words);
}

size_t dicow_words_fit(const char * const * words, size_t n, int (*tokens_of)(const char * word, void * user_data),
                       void * user_data, int budget, int * used) {
    int    total = 0;
    size_t kept  = 0;
    for (; kept < n; kept++) {
        int t = tokens_of(words[kept], user_data);
        if (t <= 0 || total + t > budget) break;
        total += t;
    }
    *used = total;
    return kept;
}

// ---------------------------------------------------------------------------
// Lines made of the words only
// ---------------------------------------------------------------------------

static uint32_t next_code_point(const char * s, size_t len, size_t * i) {
    unsigned char c = (unsigned char) s[*i];
    if (c < 0x80) {
        (*i)++;
        return c;
    }
    int      extra = c >= 0xF0 ? 3 : c >= 0xE0 ? 2 : c >= 0xC0 ? 1 : 0;
    uint32_t cp    = c & (0x3Fu >> extra);
    (*i)++;
    for (int k = 0; k < extra && *i < len; k++, (*i)++) cp = (cp << 6) | ((unsigned char) s[*i] & 0x3Fu);
    return cp;
}

static void put_code_point(char * out, size_t * n, uint32_t cp) {
    if (cp < 0x80) {
        out[(*n)++] = (char) cp;
    } else if (cp < 0x800) {
        out[(*n)++] = (char) (0xC0 | (cp >> 6));
        out[(*n)++] = (char) (0x80 | (cp & 0x3F));
    } else if (cp < 0x10000) {
        out[(*n)++] = (char) (0xE0 | (cp >> 12));
        out[(*n)++] = (char) (0x80 | ((cp >> 6) & 0x3F));
        out[(*n)++] = (char) (0x80 | (cp & 0x3F));
    } else {
        out[(*n)++] = (char) (0xF0 | (cp >> 18));
        out[(*n)++] = (char) (0x80 | ((cp >> 12) & 0x3F));
        out[(*n)++] = (char) (0x80 | ((cp >> 6) & 0x3F));
        out[(*n)++] = (char) (0x80 | (cp & 0x3F));
    }
}

/** Lower case for Latin letters (ASCII, Latin-1, Latin Extended-A); accents kept. */
static uint32_t lower_code_point(uint32_t cp) {
    if (cp >= 'A' && cp <= 'Z') return cp + 32;
    if (cp >= 0xC0 && cp <= 0xDE && cp != 0xD7) return cp + 32;
    if (cp == 0x178) return 0xFF;
    if (cp >= 0x100 && cp <= 0x17F && cp != 0x130 && cp != 0x131 && cp != 0x138 && cp != 0x149 && cp != 0x17F) {
        const bool odd_upper = (cp >= 0x139 && cp <= 0x148) || (cp >= 0x179 && cp <= 0x17E);
        if (odd_upper ? (cp % 2 == 1) : (cp % 2 == 0)) return cp + 1;
    }
    return cp;
}

/** Punctuation that may stand around a word: ASCII's, and « » ¡ ¿ … – — and curly quotes. */
static bool punctuation(uint32_t cp) {
    if (cp < 0x80) return cp > ' ' && cp < 0x7F && !(cp >= '0' && cp <= '9') && !((cp | 0x20) >= 'a' && (cp | 0x20) <= 'z');
    return cp == 0xAB || cp == 0xBB || cp == 0xA1 || cp == 0xBF || cp == 0x2026 || cp == 0x2013 || cp == 0x2014 ||
           (cp >= 0x2018 && cp <= 0x201F);
}

typedef struct {
    char *   text;  // the words, lower case, each ended by NUL
    size_t * at;    // where each word starts in `text`
    size_t   n;
} folded;

/** `s`'s words, split on spaces, the punctuation around each taken off, lower case; NULL text when out of memory. */
static folded fold(const char * s) {
    folded f   = { 0 };
    size_t len = strlen(s);
    // Lower case never takes more bytes in these ranges; one NUL per word at most.
    f.text = malloc(2 * len + 2);
    f.at   = malloc((len + 1) * sizeof *f.at);
    if (f.text == NULL || f.at == NULL) {
        free(f.text);
        free(f.at);
        f.text = NULL;
        f.at   = NULL;
        return f;
    }
    size_t n = 0, i = 0;
    while (i < len) {
        while (i < len && (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r')) i++;
        size_t j = i;
        while (j < len && s[j] != ' ' && s[j] != '\t' && s[j] != '\n' && s[j] != '\r') j++;
        // The word is s[i, j): its code points, the punctuation at both ends left out.
        uint32_t cps[DICOW_MAX_WORD_BYTES * 4];
        size_t   m = 0, k = i;
        bool     long_word = false;
        while (k < j) {
            uint32_t cp = next_code_point(s, j, &k);
            if (m == sizeof cps / sizeof cps[0]) {
                long_word = true;
                break;
            }
            cps[m++] = cp;
        }
        size_t a = 0, b = m;
        while (a < b && punctuation(cps[a])) a++;
        while (b > a && punctuation(cps[b - 1])) b--;
        if (long_word) {
            // Longer than any word given: it matches none; kept as one mark.
            f.at[f.n++] = n;
            f.text[n++] = '\x01';
            f.text[n++] = '\0';
        } else if (b > a) {
            f.at[f.n++] = n;
            for (size_t c = a; c < b; c++) put_code_point(f.text, &n, lower_code_point(cps[c]));
            f.text[n++] = '\0';
        }
        i = j;
    }
    return f;
}

static void unfold(folded * f) {
    free(f->text);
    free(f->at);
}

int dicow_words_listed(const char * text, const char * const * words, size_t n) {
    folded line = fold(text);
    if (line.text == NULL || line.n == 0) {
        unfold(&line);
        return 0;
    }
    folded * entries = calloc(n == 0 ? 1 : n, sizeof *entries);
    if (entries == NULL) {
        unfold(&line);
        return 0;
    }
    for (size_t e = 0; e < n; e++) entries[e] = fold(words[e]);
    int    count = 0;
    size_t i     = 0;
    while (i < line.n) {
        // The longest word of the list that the line holds from here.
        size_t best = 0;
        for (size_t e = 0; e < n; e++) {
            const folded * w = &entries[e];
            if (w->text == NULL || w->n == 0 || w->n <= best || i + w->n > line.n) continue;
            bool same = true;
            for (size_t k = 0; k < w->n && same; k++) {
                same = strcmp(line.text + line.at[i + k], w->text + w->at[k]) == 0;
            }
            if (same) best = w->n;
        }
        if (best == 0) {
            count = 0;
            break;
        }
        count++;
        i += best;
    }
    for (size_t e = 0; e < n; e++) unfold(&entries[e]);
    free(entries);
    unfold(&line);
    return count;
}

bool dicow_line_hollow(double start, double end, int text_tokens) {
    const double length = end - start;
    return length >= DICOW_HOLLOW_MIN_S && text_tokens < DICOW_HOLLOW_TOKENS_PER_S * length;
}

static int by_start(const void * a, const void * b) {
    const double x = ((const double *) a)[0], y = ((const double *) b)[0];
    return (x > y) - (x < y);
}

long dicow_uncovered(const dicow_turns * turns, int speaker, const double * lines, size_t n_lines, double * out,
                     size_t max) {
    size_t   n    = 0;
    double * talk = malloc(2 * (turns->n + 1) * sizeof(double));
    double * span = malloc(2 * (n_lines + 1) * sizeof(double));
    if (talk == NULL || span == NULL) {
        free(talk);
        free(span);
        return -1;
    }
    for (size_t t = 0; t < turns->n; t++) {
        if (turns->items[t].speaker != speaker || turns->items[t].end <= turns->items[t].start) continue;
        talk[2 * n]     = turns->items[t].start;
        talk[2 * n + 1] = turns->items[t].end;
        n++;
    }
    memcpy(span, lines, 2 * n_lines * sizeof(double));
    qsort(talk, n, 2 * sizeof(double), by_start);
    qsort(span, n_lines, 2 * sizeof(double), by_start);
    const double min   = n_lines == 0 ? DICOW_EMPTIED_MIN_S : DICOW_UNCOVERED_MIN_S;
    long         found = 0;
    size_t       l     = 0;
    for (size_t t = 0; t < n;) {
        // One stretch of speech: turns joined across short silences.
        double from = talk[2 * t], to = talk[2 * t + 1];
        for (t++; t < n && talk[2 * t] <= to + DICOW_UNCOVERED_GAP_S; t++)
            if (talk[2 * t + 1] > to) to = talk[2 * t + 1];
        // Lines that end before it cover nothing of it, nor of the next.
        while (l < n_lines && span[2 * l + 1] <= from) l++;
        double at = from;
        for (size_t k = l; k < n_lines && span[2 * k] < to && at < to; k++) {
            if (span[2 * k + 1] <= at) continue;
            if (span[2 * k] > at && span[2 * k] - at >= min) {
                if ((size_t) found < max) {
                    out[2 * found]     = at;
                    out[2 * found + 1] = span[2 * k];
                }
                found++;
            }
            if (span[2 * k + 1] > at) at = span[2 * k + 1];
        }
        if (to - at >= min) {
            if ((size_t) found < max) {
                out[2 * found]     = at;
                out[2 * found + 1] = to;
            }
            found++;
        }
    }
    free(talk);
    free(span);
    return found;
}
