# Sondine native

Swift 6 package for everything that touches audio hardware: the always-on
helper `sondine-audio`, the budget meter `sondine-meter`, the capture layer
`SondineCapture`, and the shared library `SondineKit`; for the surfaces
Electron cannot draw, the island beside the notch (`sondine-notch`) and
Sondine's own dictation (`sondine-dictation`: the key, the paste, the capsule;
ADR 056); the film of an annotation during a call (`sondine-annotate`, ported
from Hex, ADR 065); and, in a package of its own (`aec/`), a call's microphone without
the far voice (`sondine-aec`, ADR 055). Spec:
`docs/architecture.md` §3 and ADR 004/005.

```bash
native/scripts/fetch-models.sh     # Silero VAD v6.2 and WeSpeaker (Core ML) into native/.models (git-ignored), sha256-checked
swift build -c release             # from native/
swift test                         # Swift Testing; no capture, no permission prompts
.build/debug/sondine-phone-fixture --out a.m4a --seconds 60 --kill-after 21   # a phone file, killed mid-write
SONDINE_REAL_HAL=1 swift test --filter RealHALEnumerationTests   # opt-in: lists real devices and processes, no IO
.build/release/sondine-audio segment --in clip.wav --out result.json [--params '{"segmenter":{"preRollMs":500}}'] [--vad none]
.build/release/sondine-audio serve --socket <data>/run/audio.sock --data <data> [--models native/.models]
.build/release/sondine-audio self-test sandbox --data <data> [--models native/.models]   # ADR 010 checks, JSON lines
.build/release/sondine-audio self-test listeners [--rounds 50]   # ADR 004: Core Audio notifications, JSON lines
.build/release/sondine-voice embed --model .models/wespeaker/wespeaker_v2.mlmodelc < request.json   # voice embeddings, JSON
.build/release/sondine-notch < ../packages/protocol/fixtures/notch-commands.jsonl   # the island beside the notch, until end of input
.build/release/sondine-dictation   # Sondine's own dictation (ADR 056): `config` and the rest on stdin, until end of input
.build/release/sondine-annotate serve   # ADR 065: main's helper during a recorded call, JSON lines (packages/protocol/src/annotate-messages.ts) on stdin/stdout, until end of input
.build/release/sondine-annotate probe   # ADR 065: {"screen":"granted"|"refused"}, a real 64×40 shot, never a prompt
.build/release/sondine-annotate lab --folder ~/.sondine-annotate-lab/films   # the gesture on a fake call (pnpm dev:annotate-lab starts it)
.build/release/sondine-annotate lab-demo --folder /tmp/demo [--shot shot.png]   # the gesture scripted (key, ⇧ strokes, a click, the key held), for checks; prints the annotation
.build/release/sondine-annotate keyframes --folder <film> --record annotation-001.json [--transcript words.json]   # the finish again, with what was said
.build/release/sondine-annotate zoom --folder <film> --record annotation-001.json --at 0:03.2 --out zoom.png   # Hex's zoom around a moment or a mark (m2)
.build/release/sondine-annotate film --out /tmp/film --seconds 20 --pause-at 3 --idle-ms 3000 --resume-at 12   # films the screen (needs the grant): pieces, film.json, cost as JSON
scripts/hex-upstream.sh <hex-checkout> [<commit>]   # what changed in Hex since the commit SondineAnnotate ports (UPSTREAM.md)
.build/release/sondine-lan serve --identity <data>/lan/identity.p12 --password-file <data>/lan/password --socket <data>/run/phone.sock --name "Sondine K3QZ" --port 0 [--tailnet] [--allow-loopback]   # paired iPhones, until end of input
.build/release/sondine-lan self-test sandbox   # ADR 008: sandboxed (home write refused), listening allowed (signed build), JSON lines
scripts/build-webrtc-apm.sh        # WebRTC's audio processing (AEC3) from pinned sources into native/.deps (git-ignored), once
swift build -c release --package-path aec   # sondine-aec
swift test --package-path aec      # its tests, on signals the tests make
aec/.build/release/sondine-aec cancel < frames.pcm > out.pcm   # 160 far + 160 mic samples per frame in, 160 out; summary JSON on stderr
scripts/tap-probe-app.sh taps.jsonl [--counts 0,1,2,4,8] [--seconds 60]  # cost of N app taps (needs a grant)
```

## Targets

| Target                  | Content                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SondineKit`            | `audio/` ring buffer, rate estimator, resampler, PCM16; `detect/` envelopes, energy gate, VAD protocol, segmenter, capture-gate pipeline; `spool/` writer, recovery, manifest records; `segment/` file mode; `time/` clocks and stage costs. No ONNX Runtime.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `CSondineOnnx`          | C shim over the ONNX Runtime C API (Silero session, threading options with read-back). ORT is Microsoft's 1.24.2 pod archive, a binary target pinned by Microsoft's checksum and kept on `sondine-releases` since its upstream went offline (November 2026).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `SondineSilero`         | `SileroVoiceActivityDetector`: Silero v6.2 on ONNX Runtime 1.24.2 CPU, one intra-op thread, no spinning, sequential.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `SondineCapture`        | `hal/` the `AudioHardware` protocol, `CoreAudioHardware` and the scriptable `FakeAudioHardware`; `discovery/` device and process catalogs, process resolver; `policy/` microphone selection, attribution decision list, watchdog; `capture/` engine, IO context, track processor; `permissions/`, `power/`; `protocol/` helper wire types; `server/` Unix socket server. No ONNX Runtime.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `sondine-audio`         | `serve` (the always-on helper), `segment` (file mode, used by the bench), and the `self-test` commands `sandbox`, `listeners` and `taps`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `SondineVoice`          | `VoiceEmbedder`: WeSpeaker v2 (CC-BY-4.0, Fluid Inference's Core ML conversion) on the CPU and Neural Engine; a voice's exclusive speech, in pieces, to one pooled 256-d unit vector (windows of at most 10 s, never across two pieces, 3 to 30 s of speech). No ONNX Runtime.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `sondine-voice`         | `embed`: one JSON request on stdin (PCM16 pieces in base64, so no file is opened but the model), one JSON answer on stdout.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `SondineReadable`       | `ReadableFormatter`: capitals and marks over each voice's words, which never change; `Tokenizer`: SentencePiece's unigram model; `OnnxPunctuation`: the model, on ONNX Runtime's CPU.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `sondine-readable`      | One JSON request on stdin, one answer on stdout (below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `sondine-meter`         | Budget meter for the bench: `sample`, `summarize`, `list` (see `apps/bench`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `SondineNotch`          | The notch's wire (`packages/protocol/src/notch-messages.ts`, strict) and its geometry: where the notch is, and the island's three states around it. No AppKit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `sondine-notch`         | Call context beside the notch (ADR 025): reads `show` lines on stdin, writes the row clicked on stdout, exits at end of input. A non-activating panel above the menu bar, SwiftUI inside.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `SondineDictation`      | The dictation's wire (`packages/protocol/src/dictation-messages.ts`, strict), its gestures (hold, double tap to lock, toggle, ⎋, one key alone), the pasteboard's save and restore, and where the capsule goes (ADR 056).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `sondine-dictation`     | Sondine's own dictation (ADR 056): a Carbon hot key (press and release), or one key alone through a tap on `flagsChanged` only; pastes with ⌘V and puts the pasteboard back; plays the sounds; draws the capsule. Not sandboxed (a sandboxed app cannot post or tap events). Reads `config`, `indicator`, `flash`, `deliver` on stdin, writes `start`, `stop`, `cancel`, `delivered`, `permissions` on stdout, exits at end of input.                                                                                                                                                                                                                                                                                                                                                                                                |
| `SondineAnnotate`       | Annotating a call (ADR 065), ported from Hex (MIT, `HEX-LICENSE`, `UPSTREAM.md`): the film's plan and rate ceiling, the host and continuous clocks, the stills buffer, `FilmSchedule` (filming, the pause after 5 minutes, the last 15 seconds), `FilmStopper` (Hex's stop order and timeouts), the manifest; the gesture (`Drawing`, pure ⇧), `InkRecorder`, shapes and marks (`marksOf`), the ink's smoothing and fade, `AnnotationRecord`; the finish (`AnnotationFinish`: keyframes with spoken cues in Parakeet's languages, autocrop and the window log, ink and badges drawn with Core Graphics, the contact sheet, zoom, Hex's `annotation.json`); `ScreenWriter` (`AVAssetWriter`, H.264 at Hex's settings, the last frame held to the stop) and `ScreenFilm` (one `SCStream`, our output and the `SCClipBufferingOutput`). |
| `sondine-annotate`      | `probe` (may this process film the screen: a real 64×40 shot, never a prompt), `request` (asks macOS for Screen Recording), `film` (films the display under the pointer into a folder with the pause and the last 15 seconds, for the lab and the measures). App Sandbox and the app group.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `aec/` `CSondineAec`    | C shim over webrtc-audio-processing 2.1 (WebRTC M131, BSD-3-Clause; abseil-cpp, Apache-2.0): `AudioProcessing` with AEC3 only (never the mobile canceller), its adaptive filter 250 ms, high-pass on, no noise suppression, no gain control. The static library is built from the pinned source tarball by `scripts/build-webrtc-apm.sh` (sha256; meson and ninja pinned by hash), as no upstream binary exists.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `aec/` `sondine-aec`    | `cancel`: frames on stdin (the call's tap, then the microphone), the cancelled microphone on stdout, at background quality of service; `version`. App Sandbox only (ADR 055).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `SondineLan`            | The iPhone relay's parts (ADR 008): `PeerFilter` (which peers, a pure function of the address and the interfaces), `NetworkInterfaces` (`getifaddrs`), `LanIdentity` (PKCS #12 in memory, the key's pin), `LanRelay` (`NWListener`, TLS 1.3 only, Bonjour, limits, the byte copy), the CLI and its sandbox self-test.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `sondine-lan`           | The Mac's only network listener: `serve` accepts paired iPhones on the local network (or a Tailscale tunnel, when allowed), checks each peer before TLS, and relays it to core's `phone.sock` after one hello line; `self-test sandbox`. Core starts it and holds its stdin.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `SondinePhone`          | The iPhone app's logic (ADR 031, 032), macOS and iOS 27: the recording header, `AssetPartWriter` (fragmented m4a, header in the comment tag), `RecordingStore`, and `PhoneRecorder` behind the audio session, microphone, disk, clock and notifier protocols, with scripted fakes; iOS adapters under `#if os(iOS)`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `sondine-phone-fixture` | Writes a phone recording as the app does, optionally killed mid-write, for the cross-language test of `pnpm test:native`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `sondine-phone-e2e`     | The iPhone in the end-to-end sync test of `pnpm test:native`: SondinePhone's real sync client and URLSession transport, driven by JSON lines, against the real `sondine-lan` and core.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

## Contracts

- **IO callback**: `IOCaptureContext.ingest` validates the buffer list, downmixes to mono into
  `FrameRingBuffer.write`, and records its own duration in an atomic histogram. No lock, no
  allocation, no Objective-C or HAL call; `IOCaptureContextTests` counts heap calls on the
  callback thread through `malloc_logger`, across a ring wrap and an overflow. Overflow drops the incoming block, counts it, and flags the next stored
  block `.gapBefore` with the exact dropped frame count. Each block carries the context's format
  generation (an atomic the drain worker bumps on a rate change), so blocks queued before a rate
  change are drained at their own rate before the resampler switches.
- **Drain worker** (one per track, owns everything below): `MeasuredRateEstimator` →
  `ResampleRatePolicy` → `StreamResampler` (16 kHz mono, rebuilt on rate or channel change) →
  `SpeechActivityPipeline` (envelopes, gate, VAD, segmenter) and `SpoolWriter`
  (`append(floats:)` clamps and NaN-guards to PCM16).
- **Gaps between blocks**: host time between two blocks that neither audio nor counted ring drops
  explain becomes a `stall` gap in the spool and the pipeline when the block is flagged
  `.discontinuity` (IO restarted) or the hole exceeds max(100 ms, 1.5 blocks); shorter spacing is
  jitter or a measured rate still settling.
- **New VAD settings** (`config.vad`) reach open runs before the ack: the segmenter closes at the
  last decided window (`track-closed`) and a new one continues, so each region is decided under
  one set of settings. One VAD session per track kind lives as long as the helper.
- **Spool**: `<root>/<track dir>/<runId>/NNNN.pcm` with `NNNN.jsonl` next to it
  (`SpoolLayout`); 10 min per file, a commit every 32 000 samples (2 s): write + fsync PCM, then
  the manifest lines (pending gaps, commit, envelopes, closed regions) + fsync. Lines follow
  `packages/protocol/src/manifest.ts`; `ProtocolFixtureTests` decodes its golden fixtures.
  Sample indices count time: gaps advance them without bytes.
- **Disk full / I/O error**: the writer stops, emits `.failed`, counts samples, retries every
  10 s of audio, and on success writes a `disk-full` or `write-error` gap before resuming.
- **Recovery**: `SpoolRecovery.recover(directory:)` before any writer opens the spool; it cuts
  each PCM file to its last CRC-verified commit, drops torn or invalid trailing lines, and
  appends a `recovery-truncated` gap. The gap is synced before anything is cut, so a crash
  during recovery is finished by the next run. Idempotent. Its cost does not grow with the
  spool's history (ADR 004, « Recovery at start »): a run folder without a PCM file is not
  opened, and a file found intact gets a mark (`app.sondine.spool-verified` xattr) that spares
  it the checksum until its stamps change, in that boot, and for good once a later boot found
  it unchanged.

## Capture-gate defaults (`SpeechActivityParameters`)

| Parameter                               | Default                                                                                                                                                      |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Gate open / close margin over the floor | 9 dB / 5 dB, never below −70 dBFS, 2 frames to open, 400 ms hangover                                                                                         |
| Floor time constants                    | falls 0.2 s, rises 4 s (closed), 0.5 dB/s (open); ≤ −110 dBFS is digital silence                                                                             |
| VAD lookback / reset / startup          | 512 ms before a gate opening; reset after 1 s unevaluated; always evaluated for the first 1 s after the track's first frame above digital silence            |
| Segmenter                               | onset 0.5, offset 0.35, minSpeech 250 ms, minSilence 600 ms, maxSegment 60 s (split at the quietest window in the last 5 s), pre-roll 1.5 s, post-roll 0.8 s |

## Capture layer (`SondineCapture`)

- **HAL**: everything goes through `AudioHardware` (devices, process objects, properties,
  listeners, IOProcs, taps, aggregates, process-wide flags). `FakeAudioHardware` scripts
  hot-plug, default changes, rate changes, process IO, and `ServiceRestarted`, and calls IOProc
  blocks by hand.
- **Discovery** is listener-driven, never a scan: one listener on the process object list, and
  per object `IsRunningInput`, `IsRunningOutput` and `Devices`. Each process incarnation
  (pid, start time) is resolved once: responsibility SPI (dlsym), then parent ancestry, then
  the enclosing `.app`, then the daemon map (`avconferenced` is a FaceTime call,
  `callservicesd` is iPhone call relay). Each mapping keeps its evidence and confidence.
- **Microphone**: the pinned device (Bluetooth only with `allowBluetooth`), else the default
  input when its transport is built-in, USB, Thunderbolt or PCI, else the built-in
  microphone, else none. Bluetooth, Continuity, virtual, aggregate and loopback devices are
  never opened automatically. IOProcs use `AudioDeviceCreateIOProcIDWithBlock` with an explicit
  buffer of about 85 ms (4096 frames at 48 kHz, clamped to the device range): about 12 IO
  wakeups a second instead of 94 at the 512-frame default, against a 10 s ring drained every
  256 ms (100 ms with `--drain-interval-ms 100`).
- **System audio**: one private global tap (`system:other`, mono, unmuted) that excludes
  Sondine's own process objects (the helper, PIDs from `exclude.pids`, and their responsible
  children), on a private tap-only aggregate with `TapAutoStart` off. The exclusion list is
  updated in place; if the HAL refuses, the tap is rebuilt with the new list inside the same run
  (or system audio stops) before `exclude.pids` is acknowledged. `activity` is republished when a
  run opens or closes and when the exclusions change.
- **Rebuilds**: device list, default devices, alive, data source, wake and `ServiceRestarted`
  reconcile the microphone and the tap. A rate change rebuilds the resampler first (new epoch,
  `track.update` `rate-change`); the IOProc is restarted only if exact zeros (3 s) or a
  measured-rate mismatch above 1 % follow within 5 s. Watchdog: 15 s of exact zeros on the
  tap while a process in its scope has output running rebuilds the tap and aggregate, at most
  once per 5 min per track; a later stall is reported as `zero-suspect`. No IO cycle for 2 s
  marks the stream `stalled`; for 5 s it restarts the microphone's IOProc or rebuilds the tap,
  then again after a wait that doubles up to 5 min while nothing comes (never for a muted
  microphone). A microphone that fails to start or restart opens again 5 s later.
- **Permissions**: microphone from `AVCaptureDevice.authorizationStatus`, system audio from
  `TCCAccessPreflight` (dlsym; `unknown` when the symbol is absent). Either becomes `granted-verified`
  on its track's first non-zero sample. Requests happen only on `request.permissions`.
- **Power**: `SleepingIsAllowed=1` and `FavorSavingPower` at start; a
  `PreventUserIdleSystemSleep` assertion while a microphone speech region is open and no other
  app uses a microphone, released 45 s after the last one.
- **Pause**: built-in and USB microphones are muted through process input mute; Bluetooth IO
  stops. Sleep closes every run; wake reopens them after 2 s.

## `sondine-audio serve`

```
sondine-audio serve --socket <path> --data <dir> [--models <dir>] [--drain-interval-ms 100..1000]
                    [--vad silero|none] [--hal core-audio|fake]
```

- The socket is created with mode 0600; the helper refuses a relative path, a path over 103
  bytes, a directory it does not own or that others can write, and a path held by another
  live helper. A stale socket is removed.
- `<data>/spool` is resolved through symlinks before recovery or any write; if it leaves the
  canonical data directory (or is not a directory), `serve` exits 1 before opening the socket.
- One core client at a time (a second one gets `request.rejected`). The first message must be
  `hello`; the helper answers `ready`. Messages follow `packages/protocol` exactly; the
  golden fixtures are tested in `ProtocolGoldenTests`.
- Each connection has a generation; requests reach the engine tagged with it, and replies go
  only to the connection that asked, while it is open. A `ready` meant for a closed connection
  greets nobody.
- Capture starts with the first `config`. `clock` goes out every 10 s and after wake,
  `health` every `healthIntervalMs` (60 s by default).
- When core disconnects, capture and the spool continue. Durable events (track, region and
  commit events, warnings, errors) wait in a bounded buffer (16 384 events) and are sent after
  the next `ready`, in slices of 256 KiB; state events are not buffered, since core asks for a
  `snapshot`. Durable events a connection had not written when it closed go back to the front
  of the buffer; events the buffer cannot hold are reported as `events.dropped`. A greeted
  client whose backlog overflows is closed as not reading.
- The helper exits on end of file on stdin (Electron main's lifetime pipe), on SIGTERM,
  SIGINT or SIGHUP, and after acknowledging `shutdown` (the connection gets 2 s to take the
  ack). An unsupported `hello` closes only that connection.
- `--hal fake` runs on `FakeAudioHardware` with fake permissions and power: no hardware is
  touched and nothing can prompt. Tests and smoke runs use it. In `serve`, a
  `FakeSignalDriver` feeds every started IOProc 20 ms blocks of quiet noise with a tone one
  second in four, so the spool, the gate and health run end to end. With
  `SONDINE_FAKE_SOUNDS=<dir>`, it plays recordings instead (16 kHz mono PCM16): `mic.pcm` to
  the microphone, `call.pcm` from a fake Zoom call, once the folder holds a file `go`
  (`apps/desktop/scripts/ux/live-voices.ts`, the whole app on a recorded meeting).
- Listeners on an object Core Audio has dropped (a process that exited, an unplugged device,
  a coreaudiod restart) are discarded, not removed: removing them only logs "no object with
  given ID".

## `sondine-audio self-test sandbox`

Checks the ADR 010 sandbox from inside the helper, without a prompt or audio, one JSON line per
check on stdout, exit 0 whatever the results: `sandboxed` (informational, `sandbox_check`),
`network.denied` (a TCP connect to `--target`, default TEST-NET-1 `192.0.2.1:443`, must fail
with EPERM or EACCES), `process.resolution` (path, parent and responsible pid of the helper, its
parent and its responsible app), `process.resolution.hal` (the path of every client Core Audio
lists, apps and system daemons: what attribution resolves; the sandbox empties
`proc_listallpids`), `data.writable` and `data.unix-socket` (a file and a socket in `--data`,
removed), `models.readable` (lists `--models`, reads the Silero header; `writable` is reported,
not judged), then `summary`. Unsandboxed, `network.denied` fails by design.

The App Sandbox will not start a binary whose signature binds no Info.plist with a bundle
identifier, so `Package.swift` links `Sources/sondine-audio/Info.plist` into the executable.

## `sondine-audio self-test listeners`

Measures the notifications listener-driven discovery relies on (ADR 004), with no permission
and nothing audible. Each round starts `afplay` on a 0.6 s clip of digital silence, creates
and destroys a private aggregate device, and starts then stops this process's own output
(`AVAudioPlayer`), and records whether the process object list, the process's IO, and the
device list notified, and how fast. One JSON line per round, then `summary` with misses,
notifications per property, and p50/p95/max latencies; exit 0 whatever the results. Run it
from `.build`: the sandboxed helper cannot start `afplay`.

## `sondine-audio self-test taps`

The M0 spike on taps (architecture §3): what N process taps cost, all in one aggregate device
or one aggregate each. It starts players on a -70 dBFS tone, taps N of them for `--seconds`
per configuration, and reports coreaudiod's CPU (setuid `/bin/ps`), its own CPU and wakeups,
and each tap's frames and peak. Taps deliver silence until macOS grants system-audio capture
to the responsible app, so `scripts/tap-probe-app.sh` runs it from an ad-hoc signed
"Sondine Tap Probe.app" that macOS can ask; the probe waits for the first sample.

## Measured

- 2026-11-02, M5: Silero v6.2 takes about 70 µs CPU per 32 ms window, so 7.9 to 8.2 CPU-s per
  audio hour when the gate is open throughout; one thread, CPU time ≈ wall time. Peak
  footprint in file mode: 29 MB with Silero, 5 MB gate-only.
- 2026-11-03, M2 Air, release build: `sondine-audio` is 35.9 MB unstripped, 22.2 MB stripped
  (ONNX Runtime is most of it). The IO callback makes no heap call (`IOCaptureContextTests`).
- 2026-11-03, Téo's Mac, Developer ID build: `self-test sandbox` passes 8 of 8 with
  `--data` in the group container and `--models ~/Library/Application Support/Sondine/models`
  (outbound connect refused with EPERM; 52 Core Audio clients resolved, 24 of them system
  daemons; models readable, not writable). The app bundle's `Contents/Resources` is not
  readable by the sandboxed helper (EPERM).
- 2026-11-04, Téo's Mac, macOS 27.0.1 (26A434), `self-test listeners --rounds 50`: no missed
  notification. Process objects appear 52 ms (p50) after `afplay` is spawned and leave at its
  exit; the device list notifies in 6.7 ms (p50, max 13 ms). `IsRunningOutput` listeners
  never fired (0 of 150 output starts and stops); `Devices` listeners fired on every one, the
  stop within 50 ms of the property changing. `AVAudioPlayer` keeps output running 2.1 s
  after `stop()`.

## Transcribe worker (`transcribe-worker/`)

`sondine-transcribe-worker` runs the dictation models besides Parakeet
(Cohere Transcribe 2 and 2 Nano, Nemotron 3.5 ASR Streaming, Whisper
large-v3-turbo, and Cohere Transcribe 03-2026 for whoever kept it; ADR 056). It is C over transcribe.cpp's C API, not Swift: transcribe.cpp builds
with CMake, so the worker links its static libraries rather than joining this
package. It speaks speech.cpp's worker protocol 3 (the comment at the top of
the file lists the messages), so `createSpeechWorkerEngine` drives it.

```bash
pnpm --filter @sondine/desktop build:transcribe   # fetches transcribe.cpp at its pinned revision into
                                                  # ~/Library/Caches/Sondine/build, builds it (Metal, Release,
                                                  # kernels compiled ahead; needs Xcode's Metal toolchain),
                                                  # links the worker, stages and signs build/stage/Sondine Transcribe.app
<cache>/transcribe.cpp/<revision>/build/bin/sondine-transcribe-worker worker MODEL.gguf --device gpu --threads 4
```

The staged app is sandboxed: it reads models only in
`~/Library/Application Support/Sondine/models`. For a model elsewhere (the
integration test, a bench), use the unsandboxed binary in the build cache,
with its `default.metallib` beside it. `SONDINE_TRANSCRIBE_BINARY` points the
app and `transcribe.real.test.ts` (with `SONDINE_TRANSCRIBE_MODELS`, a folder
of the models under their upstream names) at it.

Measured on a MacBook Air M5 (32 GB, macOS 27.2.1), warm, `nice -n 19`, Q8_0,
release to text over the protocol for 2 to 19 s of synthetic French and
English (`say`): Nemotron 50 to 440 ms, Cohere 03-2026 115 to 870 ms,
Whisper 760 ms to 1.2 s (it pads to 30 s); on transcribe.cpp 0.6.0, 2 to
15 s (2026-12-08), Cohere Transcribe 2 90 to 314 ms, Nano 52 to 178 ms. Load
0.15 to 1.6 s. The weights are mapped and read by the GPU in place: the
worker's footprint stays at 110 to 240 MB, the weights (0.5 to 2.4 GB) sit
in the page cache.

The protocol code Sondine's own workers share (JSON lines out, flat
JSON objects in, base64 PCM16 chunks, stdin read line by line) lives in
`worker-common/worker-io.c`, compiled into each.

## Live worker (`live-worker/`)

`sondine-live` says who is speaking as it is said (ADR 068): a small C++
program on `libspeech.3.dylib`, the library of the very archive Sondine
Speech.app's executable comes from (pinned by sha256,
`packages/engines/src/speech-cpp/runtime.ts`), whose streaming diarizer that
executable does not offer. One process, one stream per conversation:

```jsonl
→ {"type":"chunk","id":"s1","seq":0,"pcm":"<base64 PCM16, 16 kHz>"}
← {"type":"heard","id":"s1","seq":0,"settled":3.4,"segments":[[0.4,2.1,0]],"speaking":[[2.9,1]]}
→ {"type":"cancel","id":"s1"}
```

`segments` are final, as `[start, end, voice]`; `speaking` says who talks past
`settled`. What it knows of a voice lives in its memory only: `cancel`
drops a stream's, the end of stdin ends the process.

```bash
pnpm --filter @sondine/desktop build:live   # fetches the pinned archive into <cache> if needed, builds, stages
                                            # and signs build/stage/Sondine Live.app
```

Packaged, it is `Contents/Helpers/Sondine Live.app`, with the speech app's
entitlements: App Sandbox, the models folder read-only, no network.

## DiCoW worker (`dicow-worker/`)

`sondine-dicow-worker` runs DiCoW v3.3 large, the final transcription with
voices on a Mac (ADR 067): whisper.cpp v1.8.3 with Sondine's patch
(`whisper-cpp-dicow.patch`: DiCoW's FDDT layers and STNO input, silent
windows skipped, the loop guard), behind speech.cpp's worker protocol 3. Its
`transcribe` message carries one member more, `turns`: the `[speaker, start,
end]` that `speech diarize` found, which the worker turns into each voice's
STNO mask (`dicow-turns.c`, as `apps/compute/dicow-worker/worker.py` does).
It may carry `words` too, the user's Vocabulary (ADR 046), up to 500
strings: the worker puts them before each window as Whisper's prompt,
between commas and ending with a period (« Sondine, Localify. »), whole
words in the order given until 223 tokens, and decodes again without
them a voice's lines made only of those words, three or more together
(`dicow-words.c`). `end` then counts them (`words`), never naming one.
Without the member, or with an empty array, the output is the same as
without, byte for byte. C++ over whisper.cpp's C API, for the same reason as the transcribe worker;
a separate app, as whisper.cpp's ggml and transcribe.cpp's would collide.

```bash
pnpm --filter @sondine/desktop build:dicow   # fetches whisper.cpp at its pinned revision into
                                             # ~/Library/Caches/Sondine/build, applies the patch (checked by
                                             # its sha256), builds it (Metal, Release, kernels compiled
                                             # ahead), links the worker, stages and signs build/stage/Sondine DiCoW.app
pnpm --filter @sondine/desktop test:dicow    # the worker's own test: the turns' and the words' golden
                                             # fixtures (packages/engines/src/dicow-native/fixtures) and the STNO masks; no model
<cache>/whisper.cpp/<revision>/build/sondine-worker/sondine-dicow-worker worker MODEL.bin --device gpu --threads 4
```

As for the transcribe worker, the staged app reads models only in
`~/Library/Application Support/Sondine/models`; the binary in the build
cache, with `default.metallib` from `build/bin` beside it, reads one
anywhere.

## Readable text (`sondine-readable`)

Capitals and punctuation over a transcript that has none (ADR 067: DiCoW was
trained on texts without either). It needs no audio and knows no engine: one
JSON request on stdin, a conversation's words with voices and times and its
language, one answer on stdout. `ReadableFormatter` keeps these rules, whatever
the model says:

- the words are the same, in the same order and the same places: only their
  case and the marks around them change. The module checks it on everything it
  returns; otherwise the answer is the request's text, with `checked` false;
- a segment that already has marks, and a word listed in `corrected` (the
  user's own), come back to the byte;
- each voice is read apart, and a silence of 1 s ends its sentence;
- only in the 23 languages measured (`bench/results/readable-languages-2026-12-22.md`);
  another language, or none given, leaves the text as it is.
- in French, `FrenchHyphens` then joins two neighbouring words of a segment
  where the sentence settles it (« peut- » « être », « est- » « ce »): the
  first word ends with the hyphen, the letters stay the same, and core glues
  the next word to it (`bench/results/hyphens-2026-12-23.md`).

The Cloud's worker follows the same rules (`apps/compute/dicow-worker/readable.py`,
ADR 066); both answer `packages/engines/src/readable/fixtures/rules.json`
and `hyphens.json` beside it.

The model is one of 1-800-BAD-CODE's two (Apache-2.0), in int8 on ONNX
Runtime's CPU: `large` (XLM-RoBERTa base, 279 MB) or `small` (59 MB). They are
not in the repository; `apps/bench/src/asr/dicow-native/quantize-readable.py`
makes them from the published files, with their sha256. Figures:
`bench/results/dicow-readable-2026-12-22.md`.

```bash
swift build -c release --product sondine-readable
.build/release/sondine-readable --size large --model q8.onnx --vocabulary sp.model < request.json
```

It opens no file but the model's two, so DiCoW's sandbox suits it (App Sandbox,
the models folder read-only, no network). The app ships it as
`Sondine Readable.app` (`build-mac.mjs`, `entitlements.readable.plist`, ONNX
Runtime's license in its Resources). Core starts it once DiCoW's worker has
stopped, one process per request at the lowest priority
(`packages/engines/src/dicow-native/readable.ts`): its two files come with
DiCoW's download; without them, or on any failure, the transcript keeps
DiCoW's text and the run says so in its `runtime`.

## Environment

- `SONDINE_VAD_MODEL`: Silero model path for `segment` and `serve` (default: the nearest
  `.models/silero-vad/silero_vad.onnx` above the executable). The packaged app sets it to its
  copy in the models folder.
- `SONDINE_EXPORT_MANIFESTS=<dir>`: `SpoolProtocolTests` copies the manifests it writes there,
  to validate them with `packages/protocol`.
