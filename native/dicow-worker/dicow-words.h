// dicow-words: the user's words a `transcribe` message may carry (ADR 046,
// ADR 067 « The user's words »), which the worker puts before each window as
// Whisper's prompt (`<|startofprev|>` then the words). Pure C17, no model: the
// worker's own test (dicow-turns-test.c) runs it on the golden fixtures.
//
// What this file decides, without whisper.cpp:
//   - which words a `words` member holds, and when it is refused;
//   - how many of them the prompt keeps (whole words, in the order given);
//   - which lines are made of the kept words only, so the worker can decode
//     their stretch again without the prompt.
// The words themselves never leave the worker: not in `end`, not on stderr.
#ifndef SONDINE_DICOW_WORDS_H
#define SONDINE_DICOW_WORDS_H

#include "dicow-turns.h"
#include "worker-io.h"

#include <stdbool.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

/** The Vocabulary's size (ADR 046). */
#define DICOW_MAX_WORDS 500
/** A word's length in UTF-8 bytes, as the Vocabulary allows it. */
#define DICOW_MAX_WORD_BYTES 100
/**
 * The prompt's room in tokens: whisper.cpp keeps at most n_text_ctx / 2 = 224
 * tokens before `<|startoftranscript|>`, `<|startofprev|>` one of them.
 */
#define DICOW_PROMPT_TOKENS 223
/** Lines of kept words only, together, that are decoded again without the prompt. */
#define DICOW_ECHO_MIN_WORDS 3
/** Two such lines of one voice belong together when the second starts this soon after the first ends. */
#define DICOW_ECHO_GAP_S 3.0
/** A line this long or longer is hollow under DICOW_HOLLOW_TOKENS_PER_S text tokens a second. */
#define DICOW_HOLLOW_MIN_S 4.0
#define DICOW_HOLLOW_TOKENS_PER_S 1.5
/** A voice's turns are joined across a silence this short or shorter before what no line covers is measured. */
#define DICOW_UNCOVERED_GAP_S 0.5
/** A stretch of a voice's speech this long or longer that none of its lines covers is decoded again. */
#define DICOW_UNCOVERED_MIN_S 2.0
/** For a voice with no line at all, a stretch this long or longer is (a trace emptied by the prompt). */
#define DICOW_EMPTIED_MIN_S 0.3

typedef struct {
    /** Pointers into the parsed line, valid while it lives; copied by the worker. */
    const char ** items;
    size_t        n;
    size_t        cap;
    /** `words` was in the message. */
    bool          present;
    /** Why `words` was refused, for the error line; NULL while it is fine. */
    const char *  invalid;
} dicow_words;

/** The members past protocol 3 a `transcribe` carries: `turns`, and `words`. */
typedef struct {
    dicow_turns turns;
    dicow_words words;
} dicow_members;

/**
 * A `member_hook` for `parse_message` (worker-io.h) over a `dicow_members`:
 * `turns` as `dicow_turns_hook` reads it, and `"words": ["…", …]`, up to
 * DICOW_MAX_WORDS strings of 1 to DICOW_MAX_WORD_BYTES bytes. A malformed
 * `words` (null, an object, an array of anything else) sets `invalid` and
 * refuses nothing else, so the worker answers the request with
 * `invalid_argument` (option `words`). A string, a number or a boolean never
 * reaches a hook (`parse_message` reads scalars itself): such a `words` is
 * skipped as any member it does not know, and the request has no words.
 */
bool dicow_members_hook(const char * key, cursor_t * c, bool * handled, void * user_data);

void dicow_members_free(dicow_members * members);

/**
 * How many of `words`, from the first, fit in `budget` tokens, each counted
 * by `tokens_of` (its tokens with a leading space, or -1 when it cannot be
 * read). A word that does not fit ends the list: none after it is taken, so
 * the order given is the order of priority. `*used` gets the tokens taken.
 */
size_t dicow_words_fit(const char * const * words, size_t n, int (*tokens_of)(const char * word, void * user_data),
                       void * user_data, int budget, int * used);

/**
 * How many of `words` `text` is made of, matched whole and one after the other,
 * case and the punctuation around each word aside (« Sondine, Sondine ! »
 * holds two); 0 when any other word is in it, or nothing.
 */
int dicow_words_listed(const char * text, const char * const * words, size_t n);

/**
 * Whether a line decoded with the user's words is hollow: DICOW_HOLLOW_MIN_S
 * long or longer, with under DICOW_HOLLOW_TOKENS_PER_S of its text tokens a
 * second (tokens, not words: a language written without spaces counts too).
 * The prompt can make DiCoW write a few words for a long stretch it heard.
 */
bool dicow_line_hollow(double start, double end, int text_tokens);

/**
 * The stretches of `speaker`'s speech that none of its lines covers: its
 * turns, joined across silences of at most DICOW_UNCOVERED_GAP_S, minus the
 * `n_lines` spans in `lines` (start then end, in seconds). The prompt can make
 * DiCoW skip a voice's window, or stop after a name, and leave no line at all
 * there. Only the stretches long enough to be decoded again are kept:
 * DICOW_UNCOVERED_MIN_S, or DICOW_EMPTIED_MIN_S when the voice has no line.
 * They go into `out` as pairs, at most `max`; returns how many there are,
 * more than `max` when they do not all fit, or -1 without memory.
 */
long dicow_uncovered(const dicow_turns * turns, int speaker, const double * lines, size_t n_lines, double * out,
                     size_t max);

#ifdef __cplusplus
}
#endif

#endif
