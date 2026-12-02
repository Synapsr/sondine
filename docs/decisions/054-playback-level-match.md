# 054 — Playback levels: each track brought to its speech level

Status: Accepted — 2026-12-02 (Téo: on a FaceTime call taken on the Mac, his
own voice played back far quieter than the other person's). Amends the
playback of architecture §11; the stored audio does not change.

## Context

Playback mixes an episode's tracks on one timeline (§11): each extent is
read, the tracks are summed, and the sum was clamped to int16. No track had
a gain. A call taken on the Mac has two tracks of very different levels:

- `input:BuiltInMicrophoneDevice`, the built-in microphone, raw: no voice
  processing, the user at arm's length.
- `app:com.apple.avconferenced`, the call's tap: the far voice as the call
  app plays it, already normalized, at digital level.

Measured on the episode Téo reported (11 min, read only, numbers only),
gated speech level on the VAD speech spans, by diarized speaker:

| Where                          | Speech level | Floor (10th pct.) |
| ------------------------------ | -----------: | ----------------: |
| Tap, the far voice             |   -21.8 dBFS |        -53.8 dBFS |
| Microphone, Téo                |   -49.4 dBFS |        -66.1 dBFS |
| Microphone, the far voice leak |   -50.1 dBFS |        -66.1 dBFS |

The user's voice played 27.6 dB under the far voice. The microphone also
hears the far voice from the speakers: diarization made it a second speaker
on the microphone track (57 s), named like the person called. Cross-
correlating microphone and tap on its eight longest turns: the leak follows
the tap by 11 to 18 ms (median 15 ms), 25 to 31 dB under it (median
29 dB), correlation 0.40 to 0.78. Raising the microphone raises the leak
with it.

## Decision

- **A gain per track, at playback only.** Core measures each track's speech
  level and gives every run of the track the gain that brings it to
  **-23 dBFS**, the common target (about the level a call app gives its
  far voice). Nothing stored changes: the spool, the archive, transcription
  and every analysis read the audio as captured.
- **Measured on speech, not on noise.** The level is read on the VAD's
  speech spans without roll (deleted ranges cut out, so no deleted sample is
  read), in 20 ms frames, gated as loudness meters gate (EBU R 128): frames
  under -70 dBFS are dropped, then frames more than 10 dB under the mean of
  the rest (the pauses inside a span); the level is the mean power of what
  remains. The track's floor is the 10th percentile of its frames above
  -70 dBFS. A track with under 2 s of such speech keeps its level.
- **Capped.** A track is raised by at most **18 dB**, and only so far that
  its floor stays under **-48 dBFS**, so a quiet microphone's hiss and room
  are not raised to the speech's level; it is lowered by at most 12 dB. The
  gain is rounded to 0.1 dB.
- **A soft limiter instead of clipping.** The gained tracks are summed in
  floating point, then each sample goes through a static curve: linear up
  to the knee (0.7 of full scale, about -3 dBFS), then
  `knee + room · tanh((|x| − knee) / room)`, which meets full scale only at
  infinity. Static, with no attack or release: a sample's value never
  depends on the byte range it is read in, so seeking, slicing and export
  give the same samples. Under the knee, a track at unity gain is bit for
  bit what it was.
- **Once per plan, at its first read.** The gains belong to the plan core
  caches (§11): computed in the same synchronous step as the first slice's
  checks and read, kept beside the plan (never the audio), and computed
  again only when the plan is (a new generation, a new tombstone, an open
  episode planned again; then they may move by a few tenths of a dB). Each
  track reads at most **60 s** of its speech: all of it when shorter, else
  60 windows of 1 s at an even stride through the whole episode, so the
  cost does not grow with the episode's length. The levels and gains (numbers
  only) are logged as `media.levels`.
- **Every path that mixes goes through it.** Playback in the window,
  « Exporter l'audio… » (main reads the same slices through the media
  relay), and the iPhone's playback of a Mac episode (the phone server reads
  the same slices) all come from `EpisodeMedia`. The same-moment work
  (ADR 032) places tracks on a timeline but never mixes them to be heard:
  it compares envelopes, which a gain does not change.

### Measured

On Téo's episode (read only): tap -22.5 dBFS, gain -0.5 dB; microphone
-50.5 dBFS, gain +17.7 dB (the floor cap). His voice now plays about 9 dB
under the far voice instead of 27.6 dB. 137 samples of the 11 min go past
the knee, none reaches full scale. On a made-up call at the same levels
(two synthetic voices, the leak at 15 ms and -29 dB, hiss at -66 dBFS;
`level-match.test.ts`): from 26.9 dB apart to 8.0 dB, the hiss at
-48 dBFS.

Cost, on Téo's episode (two tracks, 11 min, the spool in the page cache):
the gains take 17 to 48 ms once per plan (19 ms warm with this budget;
reading all of the speech would take 99 ms, for levels within 0.6 dB); a
1 MiB slice mixes in 0.62 to 0.70 ms instead of 0.46 to 0.52 ms. On a 3 h
call the gains read the same 60 s per track (the test counts the reads).

### The leak, once the microphone is raised

The far voice in the microphone follows the tap by about 15 ms. Raised with
the microphone, it goes from 29 dB under the far voice to about 10 dB under
(-10.8 dB on Téo's episode, -10.0 dB on the made-up call). At 15 ms it is
not heard as an echo (that takes 30 to 50 ms) but as a comb filter: a
notch every 66 Hz, the far voice's timbre moving by +2.2 / -3.0 dB, a
little hollow, wherever only the far voice speaks. It is the reason for
the 18 dB cap: at the full 26 dB the microphone wants, the leak would be
2 to 3 dB under the far voice, a doubled voice.

**Proposed, not built (waiting for Téo):** lower the microphone where only
the far voice is in it, by 15 to 20 dB with 50 ms ramps, as one more gain
the plan carries. Then the cap could rise toward the full match, the hiss
being the only limit left. Two ways to find those stretches:

1. **The envelope correlator (recommended).** The tap is the reference,
   as Sondine's own playback is in ADR 035: the 10 ms envelopes of the
   microphone and the tap, the lag found by `envelope-xcorr`, then the
   frames the tap explains at that lag (its level plus the measured
   coupling, within 7 dB) with no near-end speech. It needs no
   transcript, works on an open episode, costs a few ms per plan on
   envelopes, and when unsure lowers nothing.
2. **Diarization.** Lower the microphone on its turns given to a voice that
   also speaks on the tap. Simple, but only once the episode is
   transcribed, it found 57 s of a leak that runs under all 452 s of the
   far voice's speech, and a wrong turn would lower the user's own voice.

## Consequences

- Every episode plays level-matched, one track or several: an in-person
  recording on the built-in microphone also comes up toward the target,
  within the same caps.
- The first slice of a plan waits for its gains (under 50 ms measured).
- An open episode's gains are measured on the speech it has so far, and
  measured again when it is planned again.
- Nothing about the stored audio, transcription or the analyses changes; an
  exported WAV is what playback plays.
