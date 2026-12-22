// dicow-turns: the diarizer's turns a `transcribe` message carries (ADR 067),
// and the 4-channel STNO masks DiCoW's FDDT layers read, built exactly as
// apps/compute/dicow-worker/worker.py builds them. Pure C17, no model: the
// worker's own test (dicow-turns-test.c) runs it on the golden fixtures.
#ifndef SONDINE_DICOW_TURNS_H
#define SONDINE_DICOW_TURNS_H

#include "worker-io.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/** STNO frames per second: half of Whisper's 100 mel frames. */
#define DICOW_STNO_HZ 50
/** Whisper's window, in STNO frames (30 s). */
#define DICOW_WINDOW_FRAMES 1500
/** More voices than a request can hold is a defect of the client. */
#define DICOW_MAX_SPEAKERS 64
#define DICOW_MAX_TURNS 100000

typedef struct {
    int    speaker;
    double start;
    double end;
} dicow_turn;

typedef struct {
    dicow_turn * items;
    size_t       n;
    size_t       cap;
    /** `turns` was in the message. */
    bool         present;
    /** Why `turns` was refused, for the error line; NULL while it is fine. */
    const char * invalid;
} dicow_turns;

/**
 * A `member_hook` for `parse_message` (worker-io.h): reads `"turns":
 * [[speaker, start, end], ...]` into `user_data`, a `dicow_turns`. A
 * malformed member sets `invalid` and refuses nothing else, so the worker
 * answers the request with `invalid_argument` (option `turns`).
 */
bool dicow_turns_hook(const char * key, cursor_t * c, bool * handled, void * user_data);

void dicow_turns_free(dicow_turns * turns);

/** Checks the turns against the audio's length; NULL when fine, else why not. */
const char * dicow_turns_check(const dicow_turns * turns, double duration_s);

/**
 * The voices of `turns`, numbered 0..n-1 by first appearance (worker.py's
 * order), as a mask of `n_frames` frames per voice, 1 where the voice speaks.
 * `order[k]` is the diarizer's speaker of voice k. Returns the number of
 * voices, or -1 when out of memory; `*mask` is freed by the caller.
 */
int dicow_voice_mask(const dicow_turns * turns, int n_frames, uint8_t ** mask, int order[DICOW_MAX_SPEAKERS]);

/**
 * Voice `voice`'s STNO, interleaved per frame as whisper_set_stno takes it:
 * [silence, target, non-target, overlap] (`get_stno_mask` in worker.py).
 * `stno` holds 4 * n_frames floats.
 */
void dicow_stno(const uint8_t * mask, int n_voices, int n_frames, int voice, float * stno);

/**
 * The first frame of the 30 s where most frames have any voice
 * (`detect_meeting_language` in worker.py); the earliest such window.
 * -1 when no frame has a voice: there is nothing to transcribe.
 */
int dicow_most_active_window(const uint8_t * mask, int n_voices, int n_frames);

/**
 * How many times more probable than any other language English has to be. The
 * model leans to it without hearing it (0.44 on plain silence), and nearly
 * every wrong language was English; English itself, when spoken, is at least
 * 40 times ahead (bench/results/dicow-language-2026-12-22.md).
 */
#define DICOW_ENGLISH_ODDS 20.0f

/**
 * The language to write a request in, from the model's probability of each:
 * the most probable, English counting for DICOW_ENGLISH_ODDS times less.
 * `english` is English's index; the first of equals wins.
 */
int dicow_language(const float * probabilities, int n, int english);

/** How many of the request's 30 s blocks have voice `voice` in them: how much of the decoding is its own. */
int dicow_voice_windows(const uint8_t * mask, int n_frames, int voice);

/**
 * Where a segment of `speaker` (the diarizer's number) really starts: the
 * whisper.cpp segment's `start`, raised to the earliest of that speaker's
 * turns overlapping [start, end). A voice that enters mid-window gets
 * `<|0.00|>` from the model, and its segment would open at the window's
 * start. Unchanged when no turn of that speaker overlaps the segment.
 */
double dicow_segment_start(const dicow_turns * turns, int speaker, double start, double end);

#ifdef __cplusplus
}
#endif

#endif
