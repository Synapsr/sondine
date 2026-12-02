#ifndef SONDINE_AEC_H
#define SONDINE_AEC_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/** One echo canceller: WebRTC AEC3, mono, 16 kHz, 10 ms frames. */
typedef struct sondine_aec sondine_aec;

/** Samples in one frame: 10 ms at 16 kHz. */
#define SONDINE_AEC_FRAME 160

/** A canceller whose adaptive filter covers `filter_ms` of echo path; NULL on failure. */
sondine_aec *sondine_aec_create(int filter_ms);

/**
 * One frame: `far` is what the speakers played (the call's tap), `near` what
 * the microphone heard at the same time; `out` receives the microphone
 * without the far voice. Returns 0, or the library's error code.
 */
int sondine_aec_process(sondine_aec *aec, const int16_t *far, const int16_t *near, int16_t *out);

void sondine_aec_destroy(sondine_aec *aec);

/** The library and its version, for the tool's `version`. */
const char *sondine_aec_library(void);

#ifdef __cplusplus
}
#endif

#endif
