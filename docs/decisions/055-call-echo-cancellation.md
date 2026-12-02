# 055 — The far voice taken out of a call's microphone, after the call

Status: Accepted — 2026-12-02 (Téo, after listening to his call before and
after: « oui c'est bien mieux ! go, et peut-être activé uniquement quand
c'est nécessaire »). Follows ADR 054, whose level match it lets go all the
way on a call's microphone; reuses ADR 035's correlator for its check.

## Context

On a call taken on the Mac's speakers, the built-in microphone hears the far
voice again, about 15 ms after the call's tap, at the user's own level (ADR
054: on Téo's call, his voice -49.4 dBFS, the leak -50.1 dBFS, the tap
-21.8 dBFS). Raised to the tap's level, the microphone raises the leak with
it: the far voice twice, a comb filter, a doubled voice. Lowering the
microphone where an envelope correlator found only the leak left the
loudest leak 7.5 dB under the far voice and lowered half of the user's
double-talk.

Sondine already has the perfect reference: the call's tap is what the
speakers played. An adaptive echo canceller fed with it takes the leak out
of the microphone sample by sample, after the call, without touching capture.

## The trial

Outside the repository, on Téo's call and on a made-up one (synthetic
voices, the leak through a room: 15 ms, then about 300 ms of reflections;
6 s turns, every third overlapping 1.5 s), each canceller run once over the
whole call, ADR 054's level match after it. « Over the hiss »: without the
raised microphone's own hiss (about 14 dB under the far voice), measured
where the tap is silent and the user does not speak, to show the echo alone.

| Téo's call, dB under the far voice | Far voice only | Its loudest turns | Over the hiss | Téo's energy |
| ---------------------------------- | -------------: | ----------------: | ------------: | -----------: |
| Level match alone                  |           -2.0 |              -1.2 |          -1.5 |          0.0 |
| Envelope ducking (ADR 054's trial) |          -13.9 |              -7.5 |               |         -0.4 |
| WebRTC AEC3                        |          -19.5 |             -11.8 |         -14.4 |         -0.5 |
| AEC3, 250 ms filter                |          -18.8 |             -10.6 |         -12.4 |         -0.5 |
| SpeexDSP MDF                       |          -15.1 |              -8.4 |          -9.8 |         -0.3 |

| Made-up call: the user's frames losing 6 dB |  All | Double-talk |
| ------------------------------------------- | ---: | ----------: |
| Envelope ducking                            | 12 % |        51 % |
| AEC3                                        |  5 % |        26 % |
| AEC3, 250 ms filter                         |  4 % |        13 % |
| SpeexDSP MDF                                |  0 % |         0 % |

After AEC3, nothing of the echo stands above the microphone's own hiss
where only the far voice speaks; the ducking adds nothing after it. Speex
never touches the user's voice but leaves the most echo. DTLN-aec was not
tried. Téo listened to AEC3 then the level match on his call and chose it.

## Decision

### Only when it is needed

Each microphone of a closed call episode (context `call`, holding the Mac's
own sound too) is looked at once, per generation of the episode and per
version of the tool, newest first, past calls included:

1. **Headphones all call long: nothing to do.** Core now records where the
   Mac plays (`output_routes`, from the helper's device lists; a new
   helper closes the stretch, the route being unknown until its list). A
   route is `headphones` only when the device leaves no doubt: the
   headphone jack, or a name that says so (headphones, headset, casque,
   écouteurs, AirPods, EarPods, earbuds). A Bluetooth device of any other
   name may be a speaker, so it counts as one. A call covered from start
   to end by `headphones` stretches, with no hole, is left as it is.
2. **Else a light check: ADR 035's envelope correlator,** the call's tap as
   the reference, on the 8 stretches of 30 s where the far voice speaks
   most, its lag search cut to 600 ms (speakers play a call 5 to 300 ms
   late, Bluetooth included; a longer lag is the rhythm of the turns, which
   made a false 1.5 s « leak » on a made-up call). A lag that stands out is
   a leak. The check is sure of none only when it judged a minute of the
   far voice, or 80 % of a shorter call's (10 s at least), and found
   nothing. **A leak, or any doubt, runs the canceller**: a leak missed
   would be raised 26 dB. Past calls, with no route recorded, go through
   the check alone.
3. **The canceller.** Its outcome is a derived run (below), or `failed`
   (tried again only by another version of the tool), or `no_audio` when
   the microphone's audio is gone.

The decision and its numbers (lag, correlation, far speech judged, the
check's and the canceller's cost) are in `call_echoes`; the log says them
(`call-echo.cancelled`, `call-echo.no-leak`), never any audio.

### `sondine-aec`, in `native/`

- **WebRTC AEC3** from webrtc-audio-processing 2.1 (WebRTC M131), through a
  C shim: `AudioProcessing` with the echo canceller in its desktop mode
  (AEC3, never the mobile canceller), a **250 ms adaptive filter** (13 % of
  double-talk lowered instead of 26 %), high-pass on, no noise suppression,
  no gain control, the delay found by AEC3 itself.
- **A package of its own**, `native/aec`, so the rest of `native/` never
  needs the library. No upstream binary exists to pin as ONNX Runtime is:
  `native/scripts/build-webrtc-apm.sh` downloads the source release
  (sha256), lets meson check abseil-cpp's source and patch against the
  hashes of its wrap, builds with meson and ninja pinned by hash in a
  private virtualenv, for macOS 27 on Apple silicon, and keeps one static
  library in `native/.deps` (git-ignored), the sources cached in
  `~/Library/Caches/Sondine`. `pnpm test:native` and `pnpm build:mac` run
  it; it does nothing when the library is current. CI builds no Swift, as
  for ONNX Runtime.
- **The tool**: `sondine-aec cancel` reads frames on stdin (160 samples of
  the far end, then 160 of the microphone, PCM16 at 16 kHz) and writes 160
  samples of the cancelled microphone per frame on stdout, then one JSON
  line on stderr (frames, audio and CPU time). It runs at **background
  quality of service**. No file, no network: core spawns it per call
  microphone, like `sondine-voice`.
- **Signed like the relays**: `Contents/Helpers/sondine-aec`, an Info.plist
  bound to its signature (`app.sondine.aec`), hardened runtime, **App
  Sandbox and nothing else** (`build/entitlements.aec.plist`), with a secure
  timestamp in a release, so the app's notarization covers it.
  `scripts/check-package.mjs` checks its identifier, entitlements, licenses,
  that it starts under its sandbox, and that it takes a test tone heard
  15 ms later out by more than 15 dB.

### The stream: core reads, the tool cancels

Core reads the audio, not the tool: the spool and archive reader (CRCs, the
archive's fallback, gaps, tombstones) stays one implementation, and no
deleted sample is ever read. For each chunk of the microphone that meets
the episode's extents (whole chunks, 2 s), core reads it and, at the same
wall time, each computer run of the call (the tap, the Mac's other sound),
summed: the speakers played all of it. Frames go to the tool on a binary
pipe, as it reads them, a turn of the event loop between chunks; what comes
back is written to `archive/aec/<uid>/0001.pcm`. Audio never travels as
JSON or through oRPC.

### The derived run

- **What is stored**: one closed run per call microphone, `input:<device>#aec`,
  `derived_from_run_id` naming its source, **its samples numbered as the
  source's and its chunks exactly the source's chunks** (same start, same
  length), archived with their CRCs: 1.92 MB per minute of microphone in
  the call's extents, about 20 MB for Téo's 11 min. The raw microphone
  stays; transcription and every analysis keep reading what was captured.
- **Its audio goes with its source's**: a derived chunk whose source chunk
  over the same samples holds no audio any more (spool eviction, expiry,
  deletion) is zeroed and expired at the next expiry pass (every 10 min); a
  deletion marks and scrubs the derived chunks with the source's, in the
  same step (`deletedChunks`); the source's tombstones are the derived
  run's when it is read. Deleting the episode deletes its decisions. A new
  generation makes the copy again, and any later decision (headphones, no
  leak, failed) deletes the copy it replaces.
- **Published under retention's lock, checked again there**: the output is
  only created once retention's startup recovery has run (it removes the
  archive's temporary files). At publication, in one step with its rows,
  an episode whose generation changed (or that went) while the tool ran
  publishes nothing and is looked at again, and a chunk whose source
  chunk lost its audio meanwhile (deleted, expired, taken by a « text
  only » zone) is zeroed in the file and left out.
- **It counts apart**: never toward the archive's 20 GiB cap (it goes with
  its source), never in a backup (ADR 048): the copy leaves expired and its
  decisions do not leave, so a restored Mac makes them again from the
  restored audio.
- **No other part of Sondine sees it**: it has no speech regions and no
  episode; the spool reconciler skips derived runs.

### Playback

Playback, « Exporter l'audio… » and the iPhone (all through `EpisodeMedia`)
read a call's microphone from its derived run once there is one for the
episode's generation, then ADR 054's level match with the cancelled
microphone's cap (30 dB, its floor up to -40 dBFS), then the soft limiter.
A run read from its copy is a track of its own: a run of the same
microphone without a copy (a device restarted during the call) keeps the
usual cap.
Without a derived run (headphones, no leak, the canceller not run yet or
absent from the build), the level match applies with its usual cap (18 dB,
floor -48 dBFS). A plan sees a derived run made after it: core plans again.

## Measured

- **The check** (synthetic calls: 90 to 240 s, turns of 4 to 8 s or none,
  the leak at -29, -35, -40, -45 or -50 dB, or none): it found the leak in
  25 of 25 calls with one, lag 10 to 52 ms (one at 140 ms); without a
  leak it was sure of none in 4 of 5 and ran the canceller for the fifth
  (both voices talking at will: a lag of 230 ms at 0.51). On Téo's call it
  found the leak at 17 ms, correlation 0.97. **It runs the canceller on
  every call with a leak, and on 1 of 5 without one.** 30 to 190 ms a
  call, 95 to 119 ms on Téo's (read only), whatever the call's length (8
  stretches at most).
- **The canceller** with its 250 ms filter, at background quality of
  service, on a Mac at a load of 10 to 16 on 10 cores: 1.6 to 1.8 s of CPU
  and 2.2 to 2.6 s of wall time per minute of microphone, so about 20 s for
  Téo's 11 min call, once. At normal priority on a calmer Mac (load 7.5),
  the default filter took 0.7 to 0.8 s per minute.
- **Playback** reads the derived run like any run: no cost of its own.

## Licenses

NOTICE lists webrtc-audio-processing (BSD-3-Clause, Copyright (c) 2011,
Google Inc., with WebRTC's PATENTS grant) and abseil-cpp (Apache-2.0; its
release has no NOTICE file). Their license files ship in the app,
`Contents/Resources/licenses/sondine-aec/`.

## Consequences

- A call on the speakers plays with both voices level and the far voice
  once; the first minutes after a call ends, before its turn comes, it plays
  as ADR 054 alone made it.
- One call microphone at a time, in the background: past calls go too,
  newest first, at about 2 s of background CPU per minute of call.
- Transcription still reads the raw microphone; reading the cancelled one
  (the leak became a second speaker there: 57 s on Téo's call) is for later.
- The envelope ducking tried for ADR 054 is not kept.
