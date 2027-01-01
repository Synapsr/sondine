# 065 — Annotating a call: the screen filmed while you speak, ⇧ to draw, after Hex

Status: Proposed — 2026-12-16 (draft, phase 1: study and decision, no
product code). Amended 2026-12-16 after Téo's first test: « Capturing at
once » below replaces the toggle, the island's controls, the pause and the
15 s buffer. Amended 2027-01-01: Parakeet Ultra reads the live words in
place of v3 (ADR 019), every « regarde ici » still heard, no later
(`bench/results/parakeet-ultra-2027-01-01.md`). Builds on ADR 024
(context added to a conversation), ADR 053 (context through the notch), ADR 061 (calls from any app), ADR 060
(shortcuts), ADR 029 (private zones), ADR 015 (audio retention), ADR 011
(agents), ADR 010 (signing). Copies Hex's Annotate
(`github.com/anomalyco/hex`, MIT, studied at commit `2bf034f`).

## Context

Téo (2026-12-16) wants Hex's **Annotate** in Sondine. During a call he
presses a key: the screen is filmed while he speaks, he draws with ⇧, and
all of it (the film, the drawings, the frames, the moment) goes into the
conversation's context. Sondine keeps what was said; this gives it what was
shown, at the time it was shown.

Two points are decided and not discussed here:

- « Je veux vraiment reproduire la qualité de Hex. S'il faut que ça
  enregistre l'écran tout le long, je vois pas de problème. Il faut vraiment
  copier leur fonctionnement. » The first version films the screen as Hex
  does, not only stills.
- « Une feature dans les settings à setup ; quand tu la toggles, ça te
  demande la permission. »

### How Hex does it (commit `2bf034f`, macOS only)

Paths are relative to Hex's repository: `cc/` is `crates/capture-core/src/`,
`cap/` is `crates/capture/src/`, `host/` is `src/capture_host/`.

- **The key.** ⌥⇧S by default (`src/app_settings/hotkeys.rs:768`). A tap
  starts and a tap ends. Recording starts when the chord's modifiers come
  up, so nothing is filmed while ⌥⇧ is down (`src/capture_host.rs:2340`).
  During a recording, a press shorter than 250 ms is a tap and ends the
  capture; a press held longer draws with the pointer, with no click, until
  it comes up (`host/drawing.rs:22,152-159`). Presses within 400 ms of the
  start are ignored (`src/capture_host.rs:216`). ⎋ before the start
  records nothing. During a recording, ⎋ only leaves drawing, and ✕ in the
  capsule discards after a second click.
- **⇧ alone draws.** `pure_shift_state` (`cap/capture.rs:687`): ⇧ without
  ⌘, ⌃ or ⌥ draws, and a ⇧ left over from the start chord must come up once
  before it draws. Each pointer move while ⇧ is pure adds a point:
  - points are normalized to the target, kept as `[x·10000, y·10000, dt_ms]`;
  - a point is kept only past 1.5 pt of movement, 2,400 points at most;
  - a stroke is kept with 2 points over 6 pt (`cap/capture.rs:1246-1323`).
    The pointer comes from a listen-only `CGEventTap` (`src/suppression.rs`).
    A ⇧-click is ink, not a click; clicks still reach the app.
- **Ink on screen, not in the film.** The ink is a full-screen overlay
  (window level 102, click-through) shown on the target display. Strokes
  hold 650 ms after lifting, then fade over 650 ms
  (`src/rune_ui/.../ink.rs:30`). It is **excluded from the recording**
  (`SCContentFilter` excluding windows, `cap/capture/macos.rs:935`).
  Strokes are kept as timed vectors and drawn onto the frames afterwards
  (`cap/render.rs:435`).
- **The film.** ScreenCaptureKit on the display under the pointer
  (`cap/capture.rs:305`):
  - 60 fps, long edge 2,560 px, H.264 through `SCRecordingOutput`, cursor
    drawn, clicks not shown, no system audio (`cap/capture/macos_recording.rs:11-183`);
  - Hex's own windows and system prompts excluded.
    The stream starts cold at each capture: no buffer, no pre-warm.
  - **Stop order.** Detach the outputs, wait for each one's end (60 s at
    most), then stop the stream (10 s), on a thread of its own
    (`cc/session.rs:1-34,434-468`). Stopping the stream first makes
    ScreenCaptureKit export twice and abort.
  - **Final frame.** ScreenCaptureKit sends a frame only when the screen
    changes, so Hex stretches the last sample to the stop time
    (`cc/final_frame_hold.rs`).
  - **Clock.** Mach host time throughout. `videoOffsetMs` is the gap
    between the press and the first frame (`cap/capture/macos_recording.rs:53`).
  - **Stills for choosing.** Every 220 ms, a still 480 px wide goes into a
    thinned buffer, used to choose keyframes (`cap/capture/candidates.rs`).
- **The sound.** Hex records the **microphone only**, from its dictation
  stream, to `audio.wav` (16 kHz). Then it transcribes it (Parakeet) and
  shifts the word times for its lag (`src/capture_host.rs:681`). Words and
  strokes are linked **by time only**: each keyframe's text runs from the
  clause holding its moment to the next keyframe
  (`cap/keyframes.rs:438`).
- **Shapes** (`cap/sketch.rs:38-478`). In order: tap, circle (closure,
  area, aspect tests), line or underline, a loop inside a stroke, arrow
  (shaft and barbs), otherwise a mark. Strokes within 1.2 s join one mark
  (6 strokes at most). Each mark gets a sentence (« circled region x
  0.10–0.50… »).
- **Keyframes** (`cap/keyframes.rs:554`). 6 up to 40 s, then one more per
  20 s, 12 at most. Candidates:
  - marks first;
  - then clicks and drags, laser, scene changes (luma thumbnails);
  - then spoken cue words (« now », « here », « look »).
    A third of the slots is kept for navigation. Frames are decoded from the
    film and the ink is drawn on them in the CPU.
- **Contact sheet** (`cap/render.rs:786`). Justified rows, about 1.25
  wide, at most 1,600 px and 1.56 MP, WebP q82, numbered chips. No time
  and no words on the sheet.
- **Autocrop** (`cap/autocrop.rs`) crops the frames to the one or two
  windows where the activity was. Zoom is a command run on demand.
- **Output.** A `.hexannotation` folder, `0700` with `0600` files:
  - `annotation.json` (`formatVersion: 1`), published last by an atomic
    rename;
  - `summary.md`, `frames/`, the sheet, `recording.mp4`, `audio.wav`,
    `capture.json`.
    On finish the summary goes to the clipboard, and a paste gives the sheet
    then the text. A richer agent text exists, but is off.
- **Permissions.** Screen Recording, Microphone and Accessibility.
  `CGPreflightScreenCaptureAccess` keeps its answer from launch, so Hex
  probes with a 64×40 `SCScreenshotManager` shot in a fresh helper to tell
  « granted » from « needs a relaunch » (`cap/capture/macos.rs:205`). A
  guide (`native/permission_guide.m`) opens the Settings pane with a tile
  to drag.
- **Retention.** An hourly job: the film and the sound go to the Trash
  after 7 days, the folder after 30 (`cap/retention.rs:38-91`).
- **Recovery.** None for the film. `cap/recover.rs` is a constant, and a
  crash leaves a readable `audio.wav` only.
- **Cost.** Encoder notes on an M5 Max (`cc/av_writer.rs:31-63`): quality
  0.7 is the knee on Retina text, about 16 Mbit/s at 1440p. There is an
  IOSurface leak check over 51 captures (`perf/run-encoder-memory.py`). No
  CPU budget.

- **The last 15 seconds** (`src/capture_host/replay.rs`,
  `replay/sck.rs`; Labs › « Annotate last 15 seconds », macOS 27 and
  later). One `SCStream` with an `SCClipBufferingOutput` on the focused
  display:
  - 15 fps, long edge 2,560 px, queue depth 4 (`replay/sck.rs:27-35`);
  - Hex's overlays excluded;
  - the frames are encoded in `replayd` and none enters Hex's process.
    A press exports the last 15 s with `exportClipToURL:duration:` (8 s at
    most) into a package. Holding the key adds narration while it is held
    (300 ms at least). The clip goes through the normal pipeline (stills
    every 220 ms at 640 px, keyframes, sheet). A display change restarts the
    stream. Nothing runs while the Lab is off.
- **Visible parts of Annotate**, the rule for the first version (below):
  - the capsule at the top of the screen: red dot, timer, the pen, ✕ with
    « Discard? », « Processing… », then a check or a warning
    (`src/rune_ui/capture_capsule/surface.rs:206`);
  - the ink, the pointer's dot while ⇧ is held, a red edge glow for 1.1 s
    on a whole display;
  - autocropped keyframes and the sheet;
  - the summary on the clipboard;
  - zoom, asked by an agent (`hex annotate zoom`).
  - The area and window picker and the recording dim belong to Labs ›
    Screenshots, not to Annotate.

### Sizes

- **Rust, macOS part:**
  - `capture-core`: 6.9k lines and 1.7k of tests, on the `screencapturekit`
    crate `=11.0.0`, itself a wrapper over the Swift framework;
  - the macOS parts of `capture`: 3.9k;
  - the shared `capture.rs`: 2.8k;
  - pure logic (drawing, shapes, keyframes, render, autocrop): about 7k;
  - app glue in `src/capture_host/`: about 12k, tied to Hex's dictation
    timeline and its Rune UI.
- **Swift helper:** 1.8k lines (playback, filmstrips, mux, iPhone mirror).
  It films nothing.
- **Tests:** 23 in `sketch.rs`, 32 in `keyframes.rs`, 10 in
  `hosted_input.rs`, 6 in `drawing.rs`, 15 in `render.rs`, 14 in
  `autocrop.rs`.

### What Sondine has

- A call with its recording (`call.episode`), the island beside the notch
  during it (ADR 036, ADR 053), and context items anchored to captured
  audio (ADR 024).
- The microphone and the call's app on separate tracks, 16 kHz, each chunk
  timed on `mach_continuous_time` (architecture §3).
- Transcribed segments with **word times** (`segments.words`), named
  voices, corrections, private zones.
- Swift owns the hardware (`native/`), in SwiftPM targets, and main starts
  helpers as small apps it signs one by one (`scripts/build-mac.mjs`):
  `Sondine Notch.app` (sandboxed, no entitlement) and
  `Sondine Dictation.app` (unsandboxed, Carbon hot keys, TCC credited to
  Sondine.app). There is no Rust anywhere in the repository.
- Parakeet (Ultra since 2027-01-01, v3 before; 1.26 GB, CC-BY-4.0) in the
  near-live text's shared speech.cpp worker (ADR 019), used by near-live
  text and dictations. ADR 028's one-heavy-model rule leaves it loaded
  beside Nemotron or the text model.
- Words without times: the light transcription's Qwen3-ASR gives none
  (ADR 062, `words` empty), and the Cloud's relay interpolates them for now.

### Téo's answers (2026-12-16, on the first draft)

The Swift port is accepted. Then:

1. **Hex's experience, whole.** « J'aimerais avoir vraiment la même
   expérience que Hex. » Everything a user sees or does in Hex's Annotate
   is in the first version: autocrop, spoken cue words, zoom. Departures
   from Hex's code only where they do not show (Swift, `AVAssetWriter`,
   JPEG and PNG). Each visible departure left is a question below.
2. **Cue words live, in every language.** « Faire tourner un petit modèle
   qu'on a, pour la transcription live, et voir les mots comme "regarde
   ici". » Parakeet transcribes the microphone during the annotation; the
   final transcript recomputes the keyframes when it comes.
3. **The film is kept 7 days**, as in Hex. Keyframes, sheet and strokes
   stay with the conversation.
4. **Long calls** (« oui »): no 30-minute limit. The film runs while the
   user annotates and pauses after 5 minutes without a stroke, a click or a
   scene change. The annotation stays open until the call ends or the user
   ends it. A ⇧ stroke or the key starts filming again, and a buffer of the
   last 15 seconds (Hex's « Annotate last 15 seconds ») loses nothing at
   the restart. The buffer starts at the call's first annotation, never at
   the call's start. Its cost while paused is measured.
5. **Apps in a private zone are left out of the film.**
6. **The recording shows in the notch's island**, with the capsule's
   controls: red dot, time, ✕ confirmed by a second click.
7. **Words without times** take their segment's time.

## Decision

### Port to Swift in `native/`, keeping Hex's mechanics and numbers

A new SwiftPM library, `SondineAnnotate` (wire, pure logic, tests), and an
executable, `sondine-annotate`, staged as `Sondine Annotate.app`.

Why Swift, and not Hex's crates in a helper:

| Effect                          | Swift port                                                                                                             | Rust crates in a helper                                                                                                                                                                                                      |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build                           | One more target in `native/Package.swift`, `swift build` as today                                                      | A Rust toolchain (rustup, cargo), `build.rs` linking the Swift runtime for `screencapturekit`, and a second build system called from `build-mac.mjs`                                                                         |
| CI                              | Nothing new; `pnpm test:native` gains the tests                                                                        | rustup plus a cargo cache on the macOS runner: about 3 to 5 min cold, a second lockfile and its audits                                                                                                                       |
| What can be reused              | All of it as a model; nothing as code                                                                                  | `capture-core` only. `capture` depends on `scrawl-router` (OpenCode), and the gesture, ink and capsule live in the app crate's 12k lines of glue and Rune UI. The overlay, hot key and island must be Swift anyway (ADR 053) |
| Signing, notarization (ADR 010) | Same as `Sondine Dictation.app`: its own entitlements, checked by `check-package.mjs`                                  | The same once built. The Swift runtime linked by the crate needs an rpath that hardened runtime and notarization must accept                                                                                                 |
| Size                            | About 1 MB; system frameworks only                                                                                     | 3 to 6 MB static (objc2, screencapturekit, png, webp), plus the Swift bridge                                                                                                                                                 |
| Maintenance                     | One language for hardware, as the rest of `native/`; the reviewer reads Swift                                          | Two languages in the hardware layer, a fork of Hex to cut the router and the settings                                                                                                                                        |
| Following Hex                   | By hand, with a file map and Hex's tests turned into fixtures (below); a script lists what changed upstream            | Easier for `capture-core` only; everything else is ported by hand either way                                                                                                                                                 |
| MIT notice                      | `native/Sources/SondineAnnotate/HEX-LICENSE` (Hex's text), a header on each ported file, a line in third-party notices | The same, plus the crates' own licenses                                                                                                                                                                                      |

The `screencapturekit` crate is a thin wrapper over `SCStream`,
`SCRecordingOutput` and `SCScreenshotManager`. The parts that make Hex good
are not its Rust: they are its order of operations, its numbers and its
tests. Those are what is copied.

**Following Hex.** `native/Sources/SondineAnnotate/UPSTREAM.md` names the
Hex commit ported (`2bf034f`) and maps each Swift file to its Hex source
(`drawing.swift` ← `host/drawing.rs` and `cap/hosted_input.rs`,
`sketch.swift` ← `cap/sketch.rs`, and so on).
`native/scripts/hex-upstream.sh <commit>` lists the commits and the diff of
the mapped files since the one ported. Updating means porting that diff and
moving the line. Hex's unit tests become Swift tests, with the same inputs
and the same expected outputs. A port that drifts fails them.

**Departures from Hex's code, none of them visible:**

- **Our own writer.** Hex's annotations use `SCRecordingOutput` and then
  patch the MP4 to hold the last frame. Sondine writes with its own
  `AVAssetWriter`, with the settings of Hex's own writer
  (`cc/av_writer.rs`):
  - H.264 High, quality 0.7, its bitrate formula clamped to 1.5–40 Mbit/s;
  - a keyframe every 2 s at most, no B-frames, Rec.709;
  - the header written first.
    At the stop it appends the last frame again at the stop time and ends
    the session there. This holds the final frame with no box patching: 1.7k
    lines of Hex that need not exist here. The same stream buffers give the
    220 ms stills too, downscaled, so there is no `SCScreenshotManager` call
    every 220 ms. The stop order (outputs, then the stream, with Hex's
    timeouts) is kept.
- **No second audio, Parakeet for the live words.** See « The sound ».
- **No event tap.** See « The gesture ».
- **Ink drawn with Core Graphics** rather than Hex's CPU rasterizer, with
  its widths, colour and fade.
- **JPEG and PNG images**, as ADR 024's previews (1,568 px, q80, no
  metadata), not WebP. Hex re-encodes WebP as PNG for some agents anyway.
- **The window log** keeps each window's app and frame, not its title:
  autocrop needs frames only.

### The gesture (superseded: see « Capturing at once »)

Available only **while a call is recorded** (`call.episode`, ADR 053's
rule) and the setting is on. Otherwise the key does not exist.

1. **⌃⌥⌘A** (« Annoter »). A tap starts filming the display under the
   pointer. Filming starts when the key comes up, as in Hex. The island
   turns to **recording**, with Hex's capsule controls:
   - a red dot and the time;
   - the pen;
   - ✕.
     On a whole display, a red edge glows for 1.1 s, as in Hex.
2. **Draw** with ⇧ alone. A ⇧ left over from the chord must come up once
   (`pure_shift_state`, ported as is), and the pointer shows Hex's dot
   while ⇧ is held. Two other ways to draw:
   - hold ⌃⌥⌘A for 250 ms or more: the pointer draws until the key comes
     up;
   - the island's pen: ink flows while the button is down, until the pen is
     clicked again. Clicks then go to the ink, not the app, as in Hex.
     The ink shows in red on screen, holds 650 ms, then fades. Outside the
     pen, clicks still reach the app.
3. **Pause, when nothing happens.** After 5 minutes with no stroke, no
   click and no scene change (Hex's luma test on the stills), filming
   pauses. The annotation stays open, and the island says « En pause ».
   A ⇧ stroke, the pen or a tap on ⌃⌥⌘A films again at once. The 15 s
   buffer (below) gives the seconds before the restart, so the stroke that
   restarted it is filmed with what led to it.
4. **End** with a tap on ⌃⌥⌘A while filming (presses within 400 ms of the
   start are ignored), or ✕ then « Supprimer ? » (4 s) to throw it away.
   The annotation also ends:
   - when the call's recording ends;
   - when the Mac sleeps or locks, on a display change;
   - when listening is paused.
     There is no length limit.
5. **After.** The island shows Hex's « Traitement… », then « Annotation
   ajoutée » with a check for 2.5 s, as ADR 053's outcome. The helper
   finishes the film, the keyframes, the ink drawn onto them, the autocrop
   and the sheet, then hands them to core (below). A failure shows the
   warning with its reason (« Autorisez l'enregistrement de l'écran »,
   « Plus assez d'espace »).

⎋ while armed (before filming starts) cancels. As in Hex, ⎋ during filming
only ends a hold or the pen.

**How the helper hears it, with no new permission:**

- **The key** is a Carbon hot key (`RegisterEventHotKey`), registered only
  while a call is recorded and the setting is on. Carbon gives both press
  and release, which tap-or-hold needs; Electron's `globalShortcut` gives
  the press only. This is ADR 053's and ADR 056's way: no Accessibility, no
  Input Monitoring. With a password field in front, macOS sends no hot
  key.
- **⇧ and the pointer**, while an annotation is open (filming or paused):
  - global `NSEvent` monitors for mouse moves, drags and button events (no
    permission, ADR 053);
  - the modifiers read on each event from `NSEvent.modifierFlags`, which
    needs no permission either;
  - a 60 Hz timer, only while a stroke is open, to end it when ⇧ comes up
    without a move.
    Hex uses an event tap with Accessibility. Sondine needs neither: the
    helper never keeps or changes an event, it only reads where the pointer
    is. The pen makes the overlay take the pointer (`ignoresMouseEvents`
    off), which needs no permission.
- Clicks, drags and scrolls are timed as events, as in Hex. They make
  keyframe candidates and feed autocrop. Typed text is never read. Hex
  logs ⌘/⌃ chords by name; Sondine cannot without a tap, and they only
  label events, so it does not.

To verify in the first PR: monitors and `modifierFlags` without
Accessibility on macOS 27, on a signed build. If they need a permission,
the helper takes Hex's listen-only tap, the setting asks for Input
Monitoring too, and this decision is amended.

### The film, the pause and the last 15 seconds (superseded: see « Capturing at once »)

**One stream per call, from its first annotation:**

- the display under the pointer at the press;
- two outputs on that stream:
  - **our screen output** to the writer, at 60 fps, while filming;
  - **an `SCClipBufferingOutput`** (macOS 27, which Sondine requires),
    kept from the call's first annotation until the call's recording ends.
    It is encoded in `replayd`, and its frames never enter Sondine.

**Pausing** removes the screen output and drops the stream to Hex's buffer
rate (15 fps, `updateConfiguration`); the writer's piece is closed with
Hex's stop order and final frame.

**Filming again:**

1. export the buffer's last 15 s (`exportClipToURL:duration:`, 8 s at
   most, Hex's numbers);
2. add the screen output back at 60 fps, opening a new piece.

**After an annotation ended**, the buffer goes on until the call's
recording ends. A new annotation in the same call starts with the 15 s
before its press, as Hex's « Annotate last 15 seconds ». See question 2.

**Pieces.**

- An annotation's film is a list of pieces, each an MP4 with its start on
  the continuous clock: the filmed stretches at 60 fps, and before each
  restart the buffer's 15 s at 15 fps.
- The manifest carries them as `videoSegments`, an additive field Hex's v1
  format allows, with `video` naming the first.
- Pieces are not joined: their rates and encoders differ, and joining them
  would mean encoding them again.

**Which display.**

- A display change ends the annotation, as before. The stream follows the
  display under the pointer at each new annotation.
- When the buffer's display is not the one under the pointer at a press,
  the stream is rebuilt on the new display, without the 15 s.

**To measure in the first PR:** one stream with both outputs against
Hex's two streams (its replay stream beside its recording). The first PR
keeps whichever costs less, with the measures written here.

### The setting and its permission

- **Settings ▸ Écoute ▸ « Annoter pendant un appel »**, off by default,
  with one muted line (« ⌃⌥⌘A pendant un appel : l'écran est filmé pendant
  que vous parlez, ⇧ pour dessiner ») and a help window with a short demo.
  The key is in Raccourcis (« Partout sur le Mac »), scope `system`.
- **Turning it on asks for Screen Recording.**
  - `annotation.setEnabled(true)`: main starts the helper's
    `permissions request`, which calls `CGRequestScreenCaptureAccess()`.
    The helper is started by main, so TCC credits Sondine.app, as for the
    microphone (ADR 010). To verify on a signed build in the first PR.
  - Already granted: the switch turns on.
  - Refused or pending: the switch stays off, with « Ouvrir Réglages
    Système » (the `Privacy_ScreenCapture` pane main already opens for
    system audio) and Hex's tile to drag, ported from `permission_guide.m`
    without the private `TCCAccessPreflight`; the probe below says when it
    is granted.
- **And offers Parakeet** when it is not on the Mac: « Repérer les mots
  comme "regardez ici" pendant l'annotation » with the model's size
  (1.25 GB) and license, a download the user starts (ADR 005). Without it,
  keyframes take cue words only when the final transcript comes.
- **Probe.** `CGPreflightScreenCaptureAccess` keeps its launch-time answer,
  so the probe is Hex's: a 64×40 `SCScreenshotManager` shot in a fresh
  `sondine-annotate probe` process, when Settings shows and when the
  switch turns on, at most every 2 s. It tells « granted », « refused »
  and « granted, relaunch needed ».
- **Withdrawn later.** The next annotation fails with « Autorisez
  l'enregistrement de l'écran » and Settings says so. The switch stays on.
- **No other permission.** No microphone (the audio is `sondine-audio`'s),
  no Accessibility, no Input Monitoring. macOS may remind the user from
  time to time that Sondine can see the screen (macOS 15's periodic
  confirmation); the first PR writes down what macOS 27 does.
- The anonymous report gains nothing (ADR 042). `annotation.setEnabled`,
  `annotation.status` and the internal hand-off are « never » in
  `USAGE_RULES`.

### What is recorded, and where

- **Filmed:** the display under the pointer at the press, 60 fps asked
  (ScreenCaptureKit sends a frame only when the screen changes), long edge
  2,560 px at most, H.264, cursor drawn, no sound. The buffer's pieces:
  15 fps, same size.
- **Left out of the film**, through `SCContentFilter` (applications and
  windows, not `sharingType`, which ScreenCaptureKit ignores, ADR 025):
  - every Sondine process: the window, the island and the ink overlay
    (the ink is drawn onto the keyframes from its vectors, as in Hex);
  - macOS's own prompts, as in Hex;
  - **the apps in a private zone** (ADR 029, « Une app »), whatever its
    outcome. The filter is updated live when a zone changes, as Hex
    updates its exclusions.
- **Where.** The helper is sandboxed (App Sandbox, the application group,
  no network, no file access outside the group). It writes into
  `<data>/annotations/staging/<id>/`. When done, core adopts the files as
  ADR 024's context files, `<data>/context/<sha256>`:
  - the film's pieces (`video/mp4`);
  - each keyframe, autocropped, with its ink (`image/jpeg`, or PNG where
    it is lossless);
  - the sheet.
    So one collection, one deletion path and one backup path cover them.
    Staging is emptied at each start, like the context's.
- **The manifest.** The helper writes Hex's `annotation.json`
  (`formatVersion: 1`, plus `videoSegments`), published last by an atomic
  rename. Core keeps, in a new table `context_annotations`, one row per
  item:
  - the strokes (Hex's `[x, y, dt]` triples, as a blob);
  - the marks and their sentences, the events, the cursor, the window log;
  - the keyframe candidates (scene changes with their scores, clicks) and
    the chosen keyframes (time, file, marks, crop);
  - the target (display size, scale), the clock pair and the pieces.
    These are what the keyframes are chosen again from. The routing, the
    destination and Hex's transcript fields are not kept.
- **Size.** On a static screen, a few MB a minute; on scrolling text, up
  to Hex's caps (about 2 MB/s at 1440p), so 120 MB a minute at most. The
  pause bounds a long call: filming happens only near activity, plus 15 s
  at each restart. At the start the helper needs 2 GiB free, or the island
  says « Plus assez d'espace » and nothing films. Adopting a piece needs
  its size plus 512 MiB free, as ADR 024's copies.

### The anchor

- An annotation is a context item of a new kind, **`annotation`**, added
  to `context_kinds`.
- It is anchored and pinned at once:
  - **anchor**: the microphone's track run at the press,
    `(track_run_id, anchor_sample)`;
  - **span**: from the start of its first piece (the 15 s before a press,
    when the buffer gives them) to its end, on that track (`span_start`,
    `span_end`).
- **The clock.** At the start, the helper reads `mach_absolute_time` and
  `mach_continuous_time` together. Frame, pointer and piece times (host
  time) are turned into continuous time with that pair. No sleep happens
  inside an annotation, since it ends when the Mac sleeps. Core maps
  continuous time to the track's samples with the chunk records, as it
  aligns tracks (architecture §3).
- **Adding** follows ADR 024. The anchor is planned when the helper says
  the annotation started, on the episode `call.episode` named, and checked
  again in the add's transaction. A call whose episode was deleted
  meanwhile refuses the add, and the files are collected.
- **Splits, merges, regrouping, settling, ⌘Z:** as any pinned item. A
  tombstone meeting the span deletes it (below).

### The sound: Sondine's tracks, and Parakeet for the live words

Hex records the microphone to `audio.wav` because it has nothing else.
Sondine already keeps, for the same minutes:

- the user's voice (microphone) **and** the far side (the call's app);
- on tracks timed on the same continuous clock the annotation uses;
- transcribed, with word times (`segments.words`), voices named,
  corrections applied.

So the annotation records no audio. Strokes are linked to words through
Sondine's segments, read when the annotation is shown, not frozen at the
end:

- Each keyframe's « said » is Hex's rule (`said_per_keyframe`): from the
  clause holding its moment to the next keyframe. Core computes it from the
  segments of both tracks over the span, with the speaker's name
  (« Téo : … », « Marie : … »).
- A transcript that comes later, a correction, a reanalysis or a voice
  named later shows in the annotation with no code of its own.
- The film plays **with the conversation's audio** through the existing
  player (below): the call's both sides, levelled (ADR 054), which Hex's
  mic-only film lacks.
- Private zones and retention already apply to that audio and text. Hex's
  parallel copy would have escaped them: a « Texte seul » zone would have
  left a WAV behind.

**Spoken cue words, live (Téo's answer 2).**

- While an annotation is open, core sends the microphone's finished
  slices over its span to Parakeet. It uses ADR 019's units (every 2 s,
  each slice once, in pieces of 5 min at most), whatever the « Texte en
  direct » setting and the power source, since the user asked for this
  moment.
- The words stay in core's memory, for this annotation. They are
  published as nothing: no run, no text in the conversation. The
  near-live text, when on, publishes its own as before, and the two share
  the cache by samples, so a slice is transcribed once.
- **Worker.** Parakeet's one shared worker (ADR 019, ADR 062's handles). A
  dictation goes first: its units are ahead in the queue, so its 0.25 s
  budget (ADR 056) holds; the annotation's slices wait behind. Parakeet
  (1.3 GB) may stay loaded beside one heavy model under ADR 028's rule,
  which this does not change. Without Parakeet on the Mac, nothing runs
  during the annotation.
- **At the end**, the helper asks main for the span's words; core answers
  with Parakeet's words on the microphone, and the far side's live words
  if the near-live text has them. The words go as JSON lines with their
  times. No audio crosses the wire. The helper chooses the keyframes with
  Hex's `select_keyframes`, cue words included, then autocrops and draws
  them.
- **When the final transcript comes** (or a reanalysis), core starts
  `sondine-annotate keyframes` on the annotation. It is a short process:
  the manifest and the final words of both tracks in, new keyframes and a
  new sheet out, read from the film's pieces. Core adopts them in one
  turn, as at the add, and collects the old ones. This covers the
  languages Parakeet does not know, and corrects the live words. When the
  film has expired (7 days, below), the keyframes stay as they are.
- **Cue words.**
  - Hex's list (`SPOKEN_CUES`, `cap/keyframes.rs:300`) is ported whole,
    with its weights and its « strong » flag.
  - It is completed for every language Parakeet or Sondine transcribes,
    French first (« regarde », « regardez », « ici », « là », « voilà »,
    « maintenant », « ça », « ceci »…), each language with its own tests.
  - `SPOKEN_CUES` is data in `SondineAnnotate`, kept next to its tests.
- **Words without times** (decision 7). The light transcription's
  Qwen3-ASR leaves `words` empty, and the Cloud's relay interpolates them
  for now. A word then takes its segment's span: « said » splits at the
  segment, and a cue word in a segment snaps to the scene change nearest
  that segment's start, within its span, as Hex snaps a cue to a
  transition around the word.

### Shown and played in the conversation

- **In the Contexte strip** (ADR 024): a card with the sheet as its
  thumbnail, the time in the recording (« 12:40 », which scrolls to it),
  the length and the number of marks. The transcript marks the sentences
  of its span with its pin.
- **Opened:** a panel in the conversation (not another app). It holds:
  - the film's pieces in a `<video>` element, from
    `sondine-media://context/<itemId>?v=<version>`, the URL of a context
    image's preview, whose version (the start of the file's SHA-256) names
    which of the annotation's files; streamed by bounded ranges from core
    through main like episode audio, never cached (architecture §11). Main
    accepts `video/mp4` on context URLs only, never on an episode's;
  - the ink drawn over the film from the vectors (an SVG layer), each
    stroke at its time with its 650 ms hold and fade;
  - the conversation's audio, played by the player at the matching time.
    The film follows the player's clock: play, pause, seek and speed are
    the player's. A pause between pieces shows the last frame and
    « En pause »; playing goes on to the next piece;
  - under the film, the keyframes with their number, time and « said »: the
    sentences of both tracks 2.5 s on each side, by who said them, or what
    the helper heard while the transcript has nothing there. A click seeks
    there. Below them, the marks by name and moment (« Cercle · 0:02 »,
    « Flèche · 0:05 »; a click seeks there) and what was said over the
    whole annotation. The heading is « Annotation · 0:07 · 3 marques ».
    No coordinates in the window: Hex's sentences (« circled region x 0.30–
    0.41, y 0.25–0.32 ») are for agents and the JSON export; the Markdown
    export names the marks as the window does;
  - « Ouvrir les images » opens the sheet. « Retirer » removes the item,
    and ⌘Z brings it back (ADR 017).
- **Film expired** (7 days): the keyframes and the sheet stay, and the
  panel shows them in place of the film. **Audio expired** (30 days, ADR
  015): nothing plays; the text stays.

### Agents, MCP and export

- **`get_episode`** lists the annotation in `context` (ADR 024's fields).
  It adds:
  - `annotation`: start and end (Unix ms and local time), length, pauses;
  - the marks' sentences;
  - the keyframes, each with its time and its « said » with speakers.
    No coordinates beyond the marks' sentences.
- **`get_context_item`** on an annotation gives:
  - the contact sheet as MCP image content (1 MiB at most, ADR 024);
  - a text in Hex's `summary.md` form (`#N (M:SS) « said »`, the marks),
    built by core at read time.
    Two optional arguments:
  - `frame` (1-based) gives one keyframe with its ink instead of the
    sheet;
  - `zoomAt` (ms from the start) gives Hex's zoom: frames around that
    moment, ink drawn, each labelled `M:SS.mmm`, 3 or 4 a row
    (`cap/zoom.rs`). Core starts `sondine-annotate zoom` for it. It works
    while the film is kept, and says « film expiré » after.
    The film never reaches an agent, as audio never does (ADR 024).
- **Export.**
  - Markdown: in « Contexte », the annotation by time and length, then its
    keyframes' times and « said », and its marks by name and moment.
  - JSON: **version 3** (`sondine.transcript/3`, `sondine.day/3`,
    `sondine.search/3`, settled in the last PR). `context` items of kind
    `annotation` carry an `annotation` object: start, end, length, pauses,
    film expired, the marks' sentences, and each keyframe's time with what
    was said there (« speaker: text »); null for every other kind.
    Why not stay at `/2` with an additive change: the `/2` schemas are
    strict (`additionalProperties: false`, a closed `kind` enum), as `/1`
    was. A reader that validates against `transcript-2.schema.json` would
    reject a file holding an annotation, silently for a script that skips
    files it cannot read. A new `schema` value makes the change explicit:
    a strict reader sees a version it does not know and says so, as when
    `/1` became `/2` for the context (ADR 024). A file with no annotation
    differs from `/2` only by that value and `annotation: null` on each item.
    The published `docs/schemas/*-3.schema.json` replace the `-2` ones,
    as the `-1` ones went.
  - Image and film bytes never leave in an export. The backup (ADR 048)
    holds them, as every context file.
- Logs: kinds, counts, sizes and times; never a window title, an app name
  or a path.

### Deletion and retention

- **Deletion** is ADR 024's for a pinned item:
  - deleting the conversation, « oublier les N dernières minutes », or a
    tombstone meeting the span deletes the annotation and its files;
  - « Retirer » removes it, with ⌘Z while the history holds it;
  - the files go at the next collection.
- **The film is kept 7 days** after the annotation ends, as in Hex
  (Téo's answer 3). Core's retention job then clears the pieces' hashes
  from the row (`video_expired_at`), and the collection removes the files.
  « Garder l'audio » on the conversation (ADR 029) keeps the film too:
  the user's gesture comes first.
- **The rest stays with the conversation:** keyframes, the sheet, the
  strokes, the marks, the events. They are deleted with it, never by
  time.
- Films do not count in ADR 015's audio cap: 7 days bounds them.
  Diagnostics shows their total size.

### Private zones (ADR 029)

- No recorded call, no annotation: a zone that keeps nothing of a call
  (« Rien » on its app, « Appels et réunions ») leaves no `call.episode`,
  so the key does not exist.
- A zone that takes the **audio** (« Texte seul ») takes the **film** too,
  at the same moment. The keyframes, sheet and strokes are kept, as text
  is.
- A zone that takes the **text** (« Audio seul ») takes the keyframes'
  « said » and the live words. The images stay: they are the user's
  gesture, not a transcription.
- « Effacé après N jours » and a site left out (ADR 023) delete the
  annotation with its conversation.
- Apps in any zone are left out of the frames (Téo's answer 5).

### What runs when (superseded: see « Capturing at once »)

- **Setting off:** nothing. No helper, no hot key.
- **Setting on, no recorded call:** nothing.
- **Setting on, a recorded call, no annotation yet:** `Sondine
  Annotate.app` runs idle, holding one Carbon hot key, with no monitor, no
  stream and no timer. Main starts it with the call's recording and ends it
  after (stdin EOF, as the other helpers). Target: under 15 MiB, 0
  wakeups/s.
- **Filming:**
  - one `SCStream` at 60 fps with its two outputs, one `AVAssetWriter` on
    the hardware encoder;
  - a downscaled still every 220 ms into a buffer bounded at 384 MB, as
    Hex's;
  - the mouse monitors, and the overlay redrawing at 60 Hz while ink shows,
    100 ms otherwise;
  - in core, Parakeet's units every 2 s on the microphone's finished
    slices.
- **Paused, and after an annotation until the call ends:** the stream at
  15 fps with the buffer only, encoded in `replayd`, frames never in
  Sondine. While an annotation is open, the mouse monitors too. macOS's
  purple screen-recording indicator stays in the menu bar for that whole
  time.
- **After an annotation:** decoding the chosen keyframes, autocrop, the
  ink, the sheet, the manifest. Then the helper is idle or buffering.
- **When the final transcript comes:** one short `sondine-annotate
  keyframes` process per annotation.
- The capture path (`sondine-audio`) is never touched.

### Measures

`sondine-meter` over every PID involved: `sondine-annotate`, core, the
speech worker, and the system's `replayd` and `WindowServer` deltas, which
carry ScreenCaptureKit. GPU time from `powermetrics` where it can be read
without root, otherwise marked as not measured. The results go to
`bench/results/annotation-<date>.md`.

The scenes, 2 minutes each:

- a still slide;
- scrolling text;
- a video playing;
- the same three on a 5K external display;
- 10 minutes paused, buffer only;
- one hour of a call with three annotations and their pauses.

On the MacBook Air M5, on AC and on battery, it reports:

| Measure                                                     | Target to confirm       |
| ----------------------------------------------------------- | ----------------------- |
| Helper idle during a call: footprint, wakeups/s             | ≤ 15 MiB, ≤ 0.1         |
| Helper filming: CPU mean, footprint peak                    | ≤ 8 %, ≤ 200 MiB        |
| Paused (buffer only): helper, `replayd`, `WindowServer` CPU | ≤ 2 % in all            |
| Paused: system power delta                                  | ≤ 300 mW                |
| Filming: system power delta                                 | ≤ 1.5 W                 |
| `replayd` + `WindowServer` while filming: CPU, GPU          | recorded, no target yet |
| Parakeet during an annotation: worker CPU, delay to a word  | recorded; ≤ 4 s delay   |
| A dictation during an annotation: time to paste             | unchanged (ADR 056)     |
| Press to first frame; restart with its 15 s                 | ≤ 300 ms; ≤ 1 s         |
| End tap to « Annotation ajoutée » (1 min)                   | ≤ 3 s                   |
| `sondine-annotate keyframes` on a 10 min annotation         | ≤ 10 s                  |
| Film size per minute, per scene                             | recorded                |
| IOSurface growth over 50 annotations (Hex's check)          | < 4 MiB                 |
| `sondine-audio` during an annotation                        | unchanged within noise  |

Targets become the measures plus 15 %, as the always-on budget does
(architecture §5).

### What is not copied

- The router, OpenCode, sending to coding agents, retries, the outbox, the
  receipts, the Undo of a send. The context goes into the conversation,
  and agents read it through MCP.
- Hex's audio and its transcription (above).
- Windows, Linux, the iPhone mirror.
- Labs › Screenshots' area and window recording, its toolbar and dim.
  They are not part of Annotate.
- Hex's narration while the replay key is held. Sondine's tracks already
  hold the voice.
- The capsule's mode picker, « Inspect », the Captures window, slim ZIPs,
  `.hexannotation` folders on disk. The manifest's format is kept, so a
  later export as a Hex package stays possible.

### Visible departures, as Téo settled them (2026-12-16)

- **No clipboard.** Hex copies the summary at the end, and a paste gives the
  sheet then the text. Sondine copies nothing and offers no « Copier »
  either. Téo: « nous, ça nous sert à rien, c'est juste pour ajouter du
  contexte dans les discussions ».
- **No capsule** (amended 2026-12-16): nothing of an annotation shows in the
  island or elsewhere; Hex's capsule was first placed in the island (Téo's
  answer 6), then removed (« Capturing at once »).
- **No buffer** (amended 2026-12-16): the screen is filmed only during a
  capture, as Hex with its replay off.
- **⌘/⌃ chords** stay out of the events: no Input Monitoring. Only agents
  would see the difference. Téo: « ok ».

### Translations and the change note

- Every word (the setting, the help, Parakeet's offer, the island's states,
  the panel, the failures, Raccourcis' entry) in French and English
  through Paraglide. The island's words come from main with each `show`, as
  ADR 053's.
- `changes/annotate-calls.md`, `type: new`, in the last PR. A draft:
  « Pendant un appel, ⌃⌥⌘A filme l'écran pendant que vous parlez ; ⇧ pour
  dessiner. Le film, vos traits et les images clés vont dans le contexte
  de la conversation, au bon moment. »

### Pull requests

| #   | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Estimate |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 1   | **Filming core, buffer and pause.** `SondineAnnotate`: the plan (sizes, encoder caps, `cc/plan.rs`), the stream and its two outputs, the writer, the stop order and timeouts, the final frame, the clock pair, the stills buffer, pieces and the pause, the 15 s export; `sondine-annotate probe`, `permissions request` and a `film` command for the lab; `Sondine Annotate.app` staged, sandboxed, checked by `check-package.mjs`; `UPSTREAM.md`, `HEX-LICENSE`, `hex-upstream.sh`; Hex's plan, stop and final-frame tests ported. Spikes on a signed build (below). | 6 days   |
| 2   | **Gesture and ink, with the lab.** The Carbon key's tap-or-hold, pure ⇧, the pen, strokes, the overlay, its fade, the pointer's dot and edge glow, shapes and marks (`sketch.rs`), the 5-minute idle rule, each with Hex's tests ported. `dev:annotate-lab` (below).                                                                                                                                                                                                                                                                                                   | 5 days   |
| 3   | **The finish.** The window log, scene diffs, keyframe selection with cue words (`keyframes.rs`, the cue list completed per language), autocrop (`autocrop.rs`), frames decoded from the pieces, ink drawn with Core Graphics, the sheet (`render/sheet_layout.rs`), zoom (`zoom.rs`), the manifest published atomically, `keyframes` and `zoom` commands; Hex's tests ported.                                                                                                                                                                                          | 6 days   |
| 4   | **Wire, main and core.** `annotate-messages` in `packages/protocol` with golden fixtures for both sides; main starts the helper during a recorded call; core: the `annotation` kind, `context_annotations`, the migration, the anchor from the clock pair, adoption of pieces and images, deletion, settling, orphans, the 7-day film, zones, ⌘Z; Parakeet's live units during an annotation, the words for the helper, keyframes chosen again at the final transcript, segment times for words without times.                                                         | 6 days   |
| 5   | **Settings, permission, Parakeet's offer and the island.** The switch, its permission flow, the probe, the tile, the model offered, Raccourcis' entry (`shortcut-rules.ts`, clash checks with the dictation's keys), the island's recording, pen, pause, processing, outcome and warning states, translations.                                                                                                                                                                                                                                                         | 4 days   |
| 6   | **In the conversation.** The card, the panel, the pieces on `sondine-media:` with the ink layer, synced to the player across pauses, keyframes with their « said » from both tracks, the transcript's pins, the expired film, the design system page.                                                                                                                                                                                                                                                                                                                  | 4 days   |
| 7   | **Agents and export, then the note.** `get_episode`, `get_context_item` (sheet, `frame`, `zoomAt`, the summary), Markdown and JSON exports, the measures in `bench/results/`, architecture §2, §5 and §11, `changes/annotate-calls.md`.                                                                                                                                                                                                                                                                                                                                | 3 days   |

About 34 days of work in all. Once 1 is in, 2 and 3 can go in parallel;
once 4 is in, 5, 6 and 7 can.

**Spikes in PR 1, on a signed build:**

- ScreenCaptureKit and `SCClipBufferingOutput` under App Sandbox with the
  group;
- the TCC grant credited to Sondine.app for a helper main starts;
- mouse monitors and `modifierFlags` without Accessibility;
- macOS 27's periodic Screen Recording confirmation.

Each needs a TCC click on a test identity, never on Téo's Sondine. They are
listed for the maintainer, and their results are written in « Measured in
PR 1 » below.

### Measured in PR 1 (2026-12-16)

**Under App Sandbox.** On a MacBook Air M5, macOS 27.2, `sondine-annotate`
was signed ad hoc with App Sandbox alone (no group: the group needs the
team's signature) as `app.sondine.annotate.spike`, and launched from a
shell. Results:

- `probe` answered « granted »;
- `film` filmed into its container: one filmed piece, the buffer's export
  at the restart, a second filmed piece, and `film.json`;
- a folder in the home folder was refused.

So ScreenCaptureKit, the clip buffer and the writer work in the sandbox.
The grant was the launching app's, not Sondine's. These still need the
team's signature and a TCC click on a test identity:

- the group container;
- the grant credited to Sondine.app;
- the mouse monitors without Accessibility;
- macOS 27's periodic confirmation.

**Cost.** A release build filmed the display under the pointer
(1710×1107 pt, filmed at 2560×1656) for 70 s on Téo's Mac in use: 35 s
filming, then 35 s paused (idle shortened to 5 s), with `sondine-meter`
every second. Load was about 15, so these are first numbers, not the
targets' measures.

| Process            | Filming: CPU, footprint, energy | Paused: CPU, footprint, energy | Without a film |
| ------------------ | ------------------------------- | ------------------------------ | -------------- |
| `sondine-annotate` | 5.0 %, 86 MiB, 24 mW            | 0.25 %, 75 MiB, 1.1 mW         | —              |
| `replayd`          | 4.0 %, 42 MiB, 22 mW            | 2.3 %, 42 MiB, 9.9 mW          | 0.02 %, 10 MiB |

- `WindowServer` already ran at 36 % before the film (Téo's windows), so
  its share could not be told apart. The measures' scenes need a quiet Mac.
- The paused footprint is mostly the open annotation's stills (107 stills
  at 480 px, about 64 MB), bounded at 384 MB as in Hex. They go when the
  annotation ends.
- The pause costs about a tenth of filming in Sondine. `replayd` keeps
  about half of its filming cost, slightly over the 2 % target. That target
  stays until the measures on a quiet Mac.
- The buffer's 15 fps export at a restart was 6–9 s long in the short
  runs, as the buffer had run only that long; film sizes per scene wait
  for the measures.

**Times.**

- The export ends at the moment it was asked, so a buffer piece starts at
  that moment minus its length. Filmed pieces start at their first new
  picture, as in Hex.
- The final frame is held to the stop: 3.58 s for 3.57 s of filming, with
  the last frame once more.

### Tests

- **Swift** (`pnpm test:native`): Hex's tests, ported with their inputs
  and outputs:
  - pure ⇧ and the drawing state (16);
  - shapes and marks (23);
  - keyframes (32), and the cue words per language;
  - autocrop (14);
  - the sheet's layout and rendering (15);
  - the plan's sizes and caps (8);
  - the stop order (18, against a fake stream);
  - the final frame (13, as the writer's last frame).
    Also:
  - the writer on synthetic `CVPixelBuffer`s: final frame at the stop
    time, offset, duration;
  - pieces and pause against a fake stream and a fake clip buffer: what is
    exported at a restart and with which start;
  - the clock pair's conversion;
  - the manifest's atomic publish, `videoSegments` read back.
    No real screen and no real capture in the repository: fixtures are drawn
    by the tests.
- **Protocol**: golden fixtures read by Swift and TypeScript, as the
  others.
- **Core** (vitest, synthetic rows):
  - anchor and span from continuous times;
  - adding refused when the episode changed;
  - adoption from staging, deletion by a tombstone, settling, the orphan
    sweep;
  - the film expiring at 7 days, at « Texte seul », kept by « Garder
    l'audio »;
  - « said » per keyframe from two tracks, with words and with segment
    times only;
  - Parakeet's units over a span, queued behind a dictation's;
  - keyframes chosen again at the final transcript;
  - `get_context_item`'s sheet, `frame`, `zoomAt` and text;
  - the exports.
- **Renderer**: the card and the panel on the design system page; the ink
  layer's timing; the film following the player across a pause.

### A lab to try the gesture before merging

`pnpm --filter @sondine/desktop dev:annotate-lab`
(`scripts/dev-annotate-lab.mjs`), after the dictation lab:

- a data folder of its own (`~/.sondine-annotate-lab`);
- the protocol fake of `sondine-audio`, so no second capture helper. It
  speaks every two seconds on the microphone and the far side, with
  invented words including cue words;
- a fake call with its recording, started from the lab's HUD, and the
  notch lab's island;
- the **real** `sondine-annotate`, on the real screen, with Screen
  Recording credited to the development build;
- a HUD button that ends the capture without waiting for its quiet, and one
  that says « regarde ici » heard (amended 2026-12-16).

Téo draws with ⇧, presses ⌃⌥⌘A or says « regarde ici », waits, and finds the
annotation in the fake call's conversation with the invented words. The
lab:

- never opens Sondine's container or `Sondine Dev`;
- never changes `capture.paused`;
- starts no second dictation helper;
- reaches no network, as the flow lab.

It grows with each PR:

- **From PR 2:** `sondine-annotate lab` alone, in a small window of its
  own. A fake call, ⌃⌥⌘A, the draw key (`--draw-key`, ⌃ by default since Téo's fifth test), the
  held key, « Entendu : regarde ici », « Finir la capture maintenant »
  (`--quiet-ms` shortens the quiet). Each annotation is written to the lab's
  folder with its film, strokes and marks, listed in the window.
- **From PR 7:** `dev:annotate-lab --app`: the development app on a data
  folder and a home of its own (`~/.sondine-annotate-lab/app`), the protocol
  fake of `sondine-audio` speaking on the microphone and starting a call in
  Zoom (`SONDINE_FAKE_CALL`, its continuous clock the Mac's own, which
  `sondine-annotate` reads), annotating on, and main running
  `sondine-annotate serve --demo`: each call plays the scripted gesture
  below, the real pointer left out, on the real screen, and the annotation
  lands in the conversation. Screen Recording goes to whatever started the
  app: a terminal that has it (Localify's launchd job has none and is never
  asked). It was how the card, the panel, the film following the player and
  the ink were first seen on a real film.
- **`sondine-annotate lab-demo`** plays the gesture scripted for the checks,
  with no one at the Mac: the key, a circle and an arrow drawn with ⇧ (each
  held 250 ms first), a click, an underline drawn with the key held, then the
  quiet that ends the capture. Its key and pointer
  events are made there and go through the session as the monitors' would.
  The film and the ink on screen are real. `--shot` lets a screenshot show
  the ink, which is otherwise kept out of every capture, as Hex keeps it.

## Amendment, 2026-12-16: capturing at once

Téo tried the signed build of `989f8765` alone in a Discord voice channel. ⇧
alone did nothing; ⌃⌥⌘A then ⇧ worked. His words:

1. « Mon problème, c'est que j'ai pas envie d'avoir un shortcut qui toggle
   ce state. J'aimerais que si je suis dans une discussion et qu'à un moment
   ça entend ici ou que j'active le shortcut, que directement ça
   fonctionne. »
2. « Sur l'indicateur top notch, j'aimerais en fait le rendre invisible,
   j'aimerais ne pas l'avoir. Pour moi, ça rajoute pas d'informations vu
   que ça doit marcher tout le temps en invisible. »
3. « Sur certaines fenêtres, notamment mon navigateur, il y a l'icône bleue
   de Apple sur les trois petits points en haut à gauche qui indique que
   l'écran est enregistré. Mais quand j'utilise Hex, j'ai pas l'impression
   qu'on ait ce comportement. Est-ce qu'on pourrait pas éviter ça ? »
4. On the guards for ⇧: « On peut mettre un autre shortcut, on est
   d'accord ? »

His Hex has « Annotate last 15 seconds » off (`labs.annotate_replay` false,
`capture.replay_hotkey` null): Hex films only during a capture, which is why
it shows no indicator the rest of the time. This amendment replaces, where
they differ, « The gesture », « The film, the pause and the last 15
seconds », the island in « The setting and its permission », « What runs
when », and the visible departures on the island and the buffer.

### Nothing to toggle

During a recorded call with the setting on, three things capture at once,
with no start or end to give:

- **The draw key** (⇧ alone by default, as in Hex, until Téo chose ⌃: « Téo's fifth test » below): held and moved, it draws
  Hex's red ink, and the stroke starts a capture when it ends as real ink
  (Hex's two points over 6 pt). `pure_shift_state` and the 250 ms hold are
  kept (below).
- **A pointing phrase heard live** on the microphone (« regarde ici »,
  « regarde ça », « look at this », « mira aquí »…): an attention verb said
  to someone (« regarde », « regardez », « look », « schau »…, in every
  language of Hex's `SPOKEN_CUES`) and a word that points (« ici », « là »,
  « ça », « this », « hier »…), at most 3 words and 2 s apart. Time words
  (« maintenant », « now »), presentatives (« voilà », « voici ») and « tu
  vois » never count. Measured on Téo's calls over a month (26 calls,
  24.8 h, read only through MCP): « tu vois là » and « tu vois ça » come
  back 13 to 15 times an hour, « ça, voilà » 8, « voilà là » 6.5, « là
  maintenant » 2.4, all filler; « regarde ça » or « regarde là » with the
  two words close together came from Téo 3 times in the month, one of them
  his own test. One word alone counts even less: in one 2 h 37 call,
  « voilà » is in 74 segments.
- **Only the user's voice.** Without headphones the microphone hears the far
  side too, and its copy without the far voice (ADR 055) is made only once
  the call closed. So a word heard while the far side speaks (its app or
  system track's speech, the open region included, 300 ms around it) is left
  out: the user rarely says « regarde ici » over the other, a speaker often
  plays it.
- **The capture key** (⌃⌥⌘A by default, Raccourcis): a press captures the
  moment. It is no toggle any more. Held past 250 ms it still draws without
  a click, as Hex's key does, and the edge glows when it starts a capture:
  the one sign of a capture the user asked for, with no island now.

A capture ends on its own after **10 s** with no stroke, no pointing phrase,
no key press and no scene change (Hex's luma test on the 220 ms stills,
over 0.08). While a stroke is being drawn (the draw key or the capture key
held) it never ends, however long the stroke. Triggers within it join the
same capture; one after it starts the next (each capture a moment of the call's
one annotation, « One annotation per call » below). With scene changes alone a
capture ends at most 20 s after its last trigger: windows changing all the
time, or a video in the call, never fold gestures 25 s apart into one
annotation (first set at 60 s; the end-to-end run on a Mac in use joined
three triggers 20 s apart into one capture of 75 s). A capture whose stream never started (Screen Recording
withdrawn, ScreenCaptureKit silent past 10 s) films nothing and leaves no
annotation; Settings ▸ Écoute then says « Sondine ne peut plus enregistrer
l'écran : rien n'est filmé », since nothing else shows a capture.

Why 10 s, from Hex: Hex never ends a capture on its own (the user ends it),
so it has no such number; its nearest is the moment it keeps around a press
in « Annotate last 15 seconds ». A capture of one trigger is its trigger
plus 10 s of quiet, under those 15 s. It must also outlast what joins one
gesture: a stroke and the sentence said with it (3 to 6 s), and the phrase's
live delay (2.0 s at p95, measured below), so « regarde ici » said while
drawing lands in the stroke's capture. Hex's own grouping (strokes within
1.2 s are one mark, the ink held 650 ms and faded 650 ms) is far below it.

### The draw key and its guards, for calls an hour long

The draw key is chosen in **Settings ▸ Raccourcis**, beside the capture key
(Téo's answer 4), shown and checked only while annotating is on: off, it holds
nothing, and the dictation may take ⇧ droite. Turned on, a draw key the
dictation or the capture key holds gives way to the first free choice
(⇧ gauche when the dictation has ⇧ droite), which Raccourcis shows. With Fn,
Raccourcis says what macOS does with 🌐, as the dictation does. ⌃ alone by default (⇧ until Téo's fifth test); any modifier alone on either side or
one side (⇧, ⌥, ⌘, ⌃, left or right), Fn (🌐), a combination of modifiers
(⌃⌥, ⌥⇧…), or none. It is read from the modifier flags of each pointer
event (their device bits say the side), which needs no permission: Screen
Recording stays the only one asked. A letter is not offered: holding one
would need the keyboard watched (Input Monitoring) or the key taken from
every app. Core refuses a draw key the dictation holds (a key alone it
listens to, on a side that meets it, or the modifiers of one of its chords)
or the capture key's modifiers, and the dictation and Raccourcis refuse a key
the draw key holds, as the other shortcuts do.

Hex has no guard for this: its ⇧ draws only during a recording the user
started. Sondine's draws at any time of a call, so its rule (`DrawGate`):

- **Pure.** The key alone; a key left over from a chord must come up once
  (Hex's `pure_shift_state`, for any draw key).
- **Held.** Ink flows once the key has been down 250 ms (the hold Hex gives
  its key). A quick ⇧ for a capital or a selection never draws.
- **Not a click, a drag, a scroll or typing.** A button pressed or held (a
  drag under way, ⇧ added to lock its axis), a scroll while the key is held,
  or a keystroke since it went down, makes that press a selection, a drag, a
  sideways scroll or typing: what it drew goes at once, kept nowhere, and it
  draws no more until the key comes up. The gate sees keys only through the
  pointer's events, so a new press made with the pointer still is told by
  the modifiers' change count (`CGEventSourceCounterForEventType`): two
  changes since it was blocked, the key held alone, are a release and a new
  press; one is not (⌘ let go of ⌘⇧ leaves ⇧ held from the chord). The keystroke's time
  is `CGEventSourceSecondsSinceLastEventType`, which says when a key last
  went down, never which, with no permission. Since a stroke starts a
  capture only when it ends as ink, such a press films nothing.

Tested in Swift for ⇧ and right ⌥ (`DrawKeyTests`): the hold, ⇧ + click,
⇧ + scroll, typing with ⇧, a ⇧ left over from a chord, a one-sided key and
the other side; the pointing phrases per language and the words alone that
do not count (`PointingPhraseTests`); the schedule (`FilmScheduleTests`).

### Nothing in the island

The island of the call (ADR 036, ADR 053) is as it was before annotations:
no red dot, time, pen, ✕, « Traitement… », « Annotation ajoutée » nor
warning. The pen and ✕ go with it. An annotation is removed from the
conversation's window: ✕ on its card in Contexte, or « Retirer » in its
panel, and ⌘Z brings it back (the toast says so), as any context item.

### No buffer: the screen is filmed only during a capture

The `SCClipBufferingOutput` is gone, with the pause and its 15 s: it kept a
stream, and macOS's recording indicator, from the call's first annotation to
its end. Each capture starts its stream cold (as Hex does) and stops it when
it ends, in Hex's stop order; an annotation is one piece of film. No stream
runs between captures.

So a pointing phrase is filmed from when it is heard, not when it is said.
Measured on this Mac (MacBook Air M5, macOS 27.2, under `nice -n 19`, load
about 3): from a phrase's last word to its text, 1.06 s median, 1.96 s at
p95, over an hour (the 2 s commits, then a request of about 40 ms); from the
trigger to the stream's first frame, 215–233 ms (`sondine-annotate film`,
three runs). A still taken at detection (`SCScreenshotManager`) takes about
40 ms warm, 160 ms cold: it would win under 0.2 s over the stream's first
frame, against 1 to 2 s already lost to the live text. It was not taken at
first; since Téo's third test it is: a stroke starts its capture as its ink
flows, and the still taken then is the film's first frame, so the screen
under the stroke is filmed even when the user moves to another app at once
(« Téo's third test » below).

### The live text during the whole call

While the setting is on and a call is recorded, core reads the call's
microphone with Parakeet from its start to its end, whatever the « Texte en
direct » setting and the power source, and sends its words to the helper
(`heard`, words with their times on the continuous clock, never audio). It
reuses the near-live transcriber: when that is on, the same reads serve
both, a slice read once; when it is off, nothing is published. The sentence
being said is read too (the near-live text's tail), so a phrase is heard
before its sentence ends.

Its cost, measured with `annotate-live-bench.test.ts` (synthetic `say` voice,
40 % of the call voiced, the requests LiveTranscriber makes): an hour of
call is 1,089 requests of 40 ms (median; 56 ms at most), 41 s of compute,
the worker's CPU 8.6 s (0.24 % of a core; Parakeet runs on the GPU, whose
time and power were not measured without root), and the worker's 1.3 GB
resident for the whole call instead of unloading 60 s after its last
request. That is the cost of hearing « regarde ici »: with the setting off,
nothing changes.

### What macOS shows while a capture films

Searched, public APIs only (no private API): nothing captures the screen, as
a stream or a single still, without macOS's indicators, or hides them.

- `SCStreamConfiguration` and `SCContentSharingPicker` have no setting for
  the indicator ([SCStreamConfiguration](https://developer.apple.com/documentation/screencapturekit/scstreamconfiguration),
  [SCContentSharingPicker](https://developer.apple.com/documentation/screencapturekit/sccontentsharingpicker)).
  Apple's DTS names two ways to consent to capture, the permission and the
  picker, and nothing else ([forum 849969](https://developer.apple.com/forums/thread/849969)).
- `CGWindowListCreateImage` and `CGDisplayCreateImage` are obsoleted in the
  macOS 15 SDK ([WebKit 277564](https://bugs.webkit.org/show_bug.cgi?id=277564)),
  and return gray images from macOS 27 beta 4 ([forum 849969](https://developer.apple.com/forums/thread/849969)).
- A single `SCScreenshotManager` still already badges the title bars of the
  windows it captures ([forum 732962](https://developer.apple.com/forums/thread/732962)):
  a still would not avoid the badge either.
- `com.apple.developer.persistent-content-capture` is granted on request to
  VNC-like apps ([docs](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.persistent-content-capture));
  nothing says it hides the indicators, and annotating would not qualify.

What Hex avoids is the buffer, not the indicator: with its replay off it
shows the indicator only while it films. Sondine now does the same; the
indicator and the badge show during a capture, about 10 s after its last
trigger, and go when its stream stops. How long macOS keeps them after the
stop was not found in Apple's documents: a manual test on a signed build.

### Fixed after review (2026-12-16)

A stroke begun before a capture is taken by one capture only (then
`CaptureLedger`; since « One annotation per call », the capture starts as
the stroke inks, so no stroke waits for one);
a capture's stills are timed from its own start, the stroke's when one began
it; the apps in a private zone are read when each capture starts, so a zone
added during the call counts from the next one; ScreenCaptureKit gets 10 s to
start a stream; the 60 Hz poll and scrolls read the modifiers with their
sides from `CGEventSource.flagsState`; annotations made before keep reading a
`buffer` piece.

### Téo's second test (2026-12-16, build f99089c2)

In a Discord call, five captures started (core's `api.annotation.started`)
and only the first finished; « regarde ici » started none. Two causes, both
reproduced end to end (`test/annotate-e2e.test.ts`: the real core, main's
relay and the packaged, signed `sondine-annotate`, the key and ⇧ played in
the helper, « regarde ici » said by `say` and read by Parakeet):

- **The call's folder went from under the helper.** Once core adopted the
  first annotation, the call's folder was empty and core removed it; the
  helper, which made it only when the call began, then filmed and wrote the
  next captures into a folder that no longer existed: they failed (`film`)
  and never finished. The helper now makes the folder at each capture's
  start and before writing its record; core removes a call's folder only
  when it is empty (`rmdir`), never with what it holds.
- **Parakeet times pieces of words.** Its tokens for « Regarde ici » are
  « Reg », « ar », « de », « ici »: the phrase was looked for in pieces and
  never found, live or in the keyframes' cue words. Core now joins them into
  whole words (`wholeWords`) before sending them and for the keyframes.

Before (the helper of 0b5d6f72): 3 captures started, 1 finished, the others
`failed: film`. After: every capture started is an annotation. A local trace,
`diagnostics/annotate.jsonl` (main writes it, the helper sends `trace`
lines): the helper's start and exit, each capture's trigger, its stream's
start, its end and why, its piece, a capture without film, a phrase heard
and how late; never a word, an app, a window or an image. It never leaves the
Mac, and the anonymous report reads nothing of it.

Listed for the maintainer, never run on Téo's Sondine: the modifier flags'
device bits (left and right) and Fn on the pointer's events and in
`CGEventSource.flagsState`, from the sandboxed helper;
`CGEventSourceSecondsSinceLastEventType` for key-down and
`CGEventSourceCounterForEventType` for the modifiers, from the sandboxed
helper (if it says nothing, a keystroke is not seen, and the
hold and the pointer's stillness while typing remain the guard); the
indicator and the badge going when a capture's stream stops.

### One annotation per call (2026-12-16, after Téo's third test)

Téo, on the separate annotations of one call: « Pour moi, en vrai, je ne
sais même pas s'il faut faire plusieurs annotations. J'aurais bien vu toutes
les annotations à la suite, au fur et à mesure du temps. Je ne sais pas s'il
faut vraiment séparer. Et non, je pense pas qu'il faut séparer par app non
plus. »

So a recorded call has **one annotation, which grows during the call**:

- Each capture (a stroke, a pointing phrase, the key) is a **moment** of it:
  one more piece of film (`annotation-001-mNN.mp4`), its keyframes, its marks
  and its words, in time order. Never split by app.
- A capture ending after its 10 s of quiet makes no new card: the helper
  finishes the whole annotation again (a revision, `annotation-001-rNN`) and
  core grows the call's card at once, during the call. A capture under way
  when the call ends is finished and added, the last revision said `final`.
- The card and the panel show every moment in turn: « Annotation · 5
  moments · 9 marques » (one moment keeps « Annotation · 0:07 · 3
  marques »). A click on a keyframe or a mark goes there.
- Agents and exports read the same annotation with all its moments
  (`moments` in the export, « N moments over M:SS » in the summary). Each
  moment has keyframes of its own; the sheet shows at most 16 (the marked
  ones first, then the latest), and every keyframe stays a file of its own
  (`frame`) and `zoomAt` reaches any moment while the film is kept.
- ✕ removes the call's whole annotation (⌘Z brings it back). Removing one
  moment is not simple (its keyframes, marks and film are one manifest):
  left for later.
- The film is kept 7 days for the whole annotation, counted from its last
  moment (« After the second review » below); the keyframes, the sheet and
  the strokes stay with the conversation.
- Annotations made before (one per capture) stay as they are; none is
  merged.

### Téo's third test (2026-12-16, build 21b88b17)

- **The first ⇧ press did not draw.** macOS sometimes counts a modifier's
  own press as a key-down at the same instant (3 of 11 changes on this Mac):
  the press was voided as typing. A keystroke now counts only 30 ms after
  the key went down. The local trace says each of the guard's decisions
  (`press-seen`, `ink-started`, refused as a click, a drag, a scroll,
  typing, a chord's leftover, too short).
- **The stroke that started a capture was not filmed.** The capture started
  when the stroke ended, and its stream's first frame came 0.3 to 1.2 s
  after the ink. A stroke now starts its capture as its ink flows; the still
  taken then (40 to 160 ms) is the film's first frame; a mark's keyframe is
  taken from an instant its ink was on the filmed screen, never from the app
  opened right after. A press then voided throws its capture away: its film
  is deleted, nothing is added.

### Téo's fourth test: fewer repeated keyframes, the black player (build f39312c9)

It worked: the first ⇧ inked, four strokes, two moments, one annotation. Téo:
« C'est juste qu'on a beaucoup de screens qui ne sont pas forcément
nécessaires… quitte à avoir des data, autant avoir plus que moins », « j'ai
trois fois le même screen, ces trois-là », « deux fois le même », and
« Peut-être voir si on garde autant d'informations ou si on essaye de
rectifier légèrement pour ne pas avoir trop de doublons. »

- **Repeated keyframes go** (`dropRepeatedKeyframes`): of two neighbours in
  time that show the same screen, one goes and the other takes its words, in
  order, and its click. The same screen is Hex's own scene test under its bar
  for a scene change (0.08); on the same front window (same window, same
  place and size), under 0.15: a page scrolled by a few lines. On Téo's
  annotations the neighbours fell in three groups: 0 to 0.001 (the same frame
  twice), 0.043 to 0.056 (the pointer or a caret moved), 0.082 to 0.121 (his
  « trois fois le même screen »: one conversation scrolled); another app is
  0.7 and more.
- A keyframe drawn with ink (a mark's, or a stroke's of its moment) **never
  goes**: of an inked one and a bare one, the bare one goes; two inked ones
  both stay. Otherwise the stronger reason stays (a click, a spoken cue, a
  scene change), the later at a tie (the screen as it settled).
- « At least 2 per moment » was a budget, never a floor: a moment may still
  pick up to 2 keyframes when the call has many moments (12 shared out). Each
  moment now keeps **at least one** after the repeats go, even when it shows
  what the moment before showed.
- Measured on Téo's annotations 7, 8 and 9 (read-only, a copy of the
  database and the films in a temporary folder, deleted after; their
  keyframes made again with the same input by the old and the new helper):
  3 → 2, 5 → 3 and 12 → 8 keyframes; 8 marks of 8 keep their keyframe; the
  words over the keyframes are the same (31, 40 and 242).
- **The black player.** The films have no black frame (their luma at each
  second, all three). The panel set the film again at each of the player's
  updates once it was 0.3 s off; a 60 fps screen film seeks to a frame from
  its last keyframe, a few hundred ms here, so while playing (or opened while
  playing) it kept seeking and never showed a frame. It now never seeks while
  a seek is under way, catches a small drift up by playing up to 10 % faster
  or slower, and seeks only past 1.5 s. Each moment's piece has a video of
  its own, loaded once and shown in turn: between two moments the last frame
  of the moment before stays, as before the first the first frame.

### After the second review (2026-12-16)

- **Each moment films the display under the pointer** as it starts, and the
  ink lands there: a call's first moment on one display no longer holds the
  next ones. Each piece names its display (`display` in the record,
  `target` in the manifest's segment when it is not the annotation's);
  keyframes and autocrop work moment by moment on their piece's display;
  the panel takes each piece's shape. `zoomAt` draws normalized ink on the
  film's own frames, whatever their display.
- **Nothing is left behind.** At quit, main waits (25 s at most) for the
  helper's last revision and for core to take it, before core stops. The
  helper's input stays open after the call ends until its last revision
  came (20 s at most), so that revision gets its words; if it gets none (main
  gone, a timeout), it keeps the words of the revision before. The final
  revision is said once it is written. At start, core adopts what a call's
  folder still holds (the app quit or updated during a call, the Mac went
  off, the helper crashed or was killed): its latest finished revision as its
  last; then the folder goes, with what it holds. Never the call being
  recorded, nor a folder touched in the last 5 minutes.
- **Pieces are numbered only up**: a capture thrown away never frees its
  number, so no film is written over another, nor removed in its place.
- **A film a private zone took never comes back**: a later revision adds no
  piece to it. The film's 7 days count from the annotation's **last
  moment**, the whole film at once: it is one film the panel plays whole, and
  a call lasts hours at most, so its first moments are kept that much longer.
- **A call's revisions are taken one after the other**, and a revision older
  than the card's is refused as it is written (`growAnnotation`). The card is
  found in the database (the episode and the annotation's start), so a core
  restarted during the call grows the same card.
- **The draw key's press seen again**: a release with no pointer event left
  the gate on the old press (refused as typing, or drawing without its hold).
  A new press is seen when the key went down again since (30 ms past the
  press's start, a reading's jitter) or the modifiers changed since. The
  30 ms stay for the key's own press read as a key-down at the same instant.
- A capture thrown away leaves nothing: its strokes, clicks, windows and
  cursor go, and a call annotation it began with nothing kept starts afresh
  at the next capture. A stroke still drawn when the call ends is kept only
  if it is ink, and then the annotation is said started. A stream that
  starts past its 10 s leaves no writer behind. The summary for agents
  counts no `buffer` piece as a moment.

### Téo's fifth test (2026-12-16, build cab87e60)

Téo: « en vrai je pense qu'on peut garder comme ça en première phase ». The
sweep at start removed the empty folder of a call left before.

- **The first draw press refused again**, as typing: « j'ai cliqué, je suis
  rentré dans la discussion Discord, j'ai attendu 3-4 secondes, j'ai appuyé
  sur Shift et j'ai dû réappuyer une fois ». The trace said `refused-typing`,
  then `ink-started` on the second press. The keystroke was read from the
  session's count (`combinedSessionState`), which also counts the key-downs
  apps post (Discord, a paste, a utility's shortcut). Typing is now read from
  the keyboard itself (`hidSystemState`), as are the modifiers' count and the
  key's own time; a key-down only an app posted never voids a press, it is
  said (`posted-keystroke`). Both traces carry how long after the press the
  keystroke came, never which key. Watched passively for 5 minutes on this
  Mac: one ⇧ press, no keystroke from either source; the cause in Téo's
  Discord is the likely one, not proven.
- **⌃ alone draws by default**, Téo's choice (« mets ⌃ par défaut alors »),
  where Hex draws with ⇧. ⇧ is in every capital and every ⇧-click that
  selects: more refusals and false starts. Téo's Hex dictates with ⇧ + %
  held, and Hex draws with ⇧ during its recordings: two apps would answer one
  key during a call. Fn and right ⌥ are the dictation's usual keys; ⌘ is in
  every shortcut. ⌃ alone serves almost nothing on macOS, and sits bottom
  left: the left hand holds it while the right one draws. A user with no draw
  key stored gets ⌃. When the dictation or the capture key holds it, the key
  gives way in this order: ⌃, left ⌃, right ⌃ (the other side being the
  dictation's), ⇧ and its sides, ⌥, ⌘, Fn last. The guards hold for ⌃: ⌃ +
  click (a right click) and ⌃ + scroll (macOS's zoom) void the press, ⌃ + an
  arrow (another Space) is typing, and ⌃ still held after ⌃⌥⌘A does not draw
  until it is pressed again.
- **The panel, as Téo asked**: « On pourrait supprimer ouvrir les images »:
  the button that opened the sheet in Preview is gone. « Cette vue est cool
  des différentes images », « quand on clique sur une image, faudrait l'ouvrir
  en plus grand », « pouvoir avec la flèche changer d'image »: a keyframe
  clicked opens large in the window, ← and → go to the one before or after
  (the film follows), Escape closes; its only words are its number and time.
  « La partie ce qui a été dit, je ne sais pas si c'est très pertinent de la
  garder ici »: gone from the panel, kept for agents and exports. « Des fois
  ici c'est trop zoomé », « là j'ai juste changé d'application, donc il
  faudrait avoir tout l'écran »: a keyframe without ink (a scene or an app
  changed) shows the whole screen; one with ink keeps its crop, with twice
  Hex's margin around the activity and at least 40 % of the screen's longer
  side (Hex: 25 %). The panel loads a moment's video only when it is shown.

### After the third review (2026-12-16)

- **The sweep read the wrong start.** Its record's keys are sorted and
  `pieces` comes before `startNs`: the first `startNs` in the text was the
  first piece's, so an adopted revision missed its call's card and made a
  second one. The record's own top-level `startNs` and `endNs` are read now,
  from their digits (past 2^53).
- **A card removed during the call stays removed**: the removal is kept in
  the settings for that call (its episode and start), so no later revision,
  the sweep's included, makes it again. ⌘Z brings it back whole, its
  manifest, record and files with it (⌘Z brought back the item alone, an
  unreadable card, before), and its next revisions grow it.
- **Each moment's autocrop sees its own ink and clicks only**, its windows and
  cursor, timed to its end.
- **The quit is bounded whole**: main waits 25 s at most for the helper's last
  revision and core's adoption, then goes on without waiting for it again;
  a helper finishing late is never killed: its last revision stays in its
  call's folder and core adopts it at the next start.
- **The sweep runs again** 6 minutes after the first, for a folder too fresh
  then (a relaunch after an update, a quit and reopen); a crash's `rework-`
  and `zoom-` copies (they may hold words) go whatever is recorded; a
  revision half written (its record, no manifest) is never taken: the one
  before it is. It also runs 6 minutes after each recorded call ends: a call
  with no last revision (nothing captured, a capture thrown away) left its
  folder, which waited for the next launch (two empty ones on Téo's Mac,
  2026-12-17).
- **Repeated keyframes merge only within a moment**: another moment's words
  and click belong to its own time and screen.
- **The helper says whether a last revision comes** (`last-revision`) once
  the call ended: main keeps its input open for that revision's words until
  it came, and closes it at once when none will (a call with no annotation,
  a last capture thrown away). A capture a stroke began, announced only as it
  ends, is waited for.
- **Keyframes made again with the final transcript** run in their call's turn
  and replace only the revision they were made from: a newer one keeps its
  own.

### After the fourth review (2026-12-16)

- **A key left from a chord never draws.** Letting go of ⌘ then ⌥ after
  ⌃⌥⌘A is two changes of the modifiers with ⌃ still held, which the rule
  « two changes since it was blocked are a new press » took for one: ink
  flowed 250 ms later. After a chord holding the draw key (one the pointer's
  events showed, the annotation key pressed, or one read between them), only
  the key seen up frees it; the count of changes frees only a press voided
  with the key alone held (a click, typing). The modifiers are read 20 times
  a second during a call (`CGEventSourceFlagsState`, no permission, 1.4 µs a
  read, about 0.1 s of CPU an hour plus the timer's wakeups, with 20 ms of
  slack), so the key's release is seen without the pointer moving.
- **A stretch forgotten takes the call's card for good.** « Effacer les N
  dernières minutes », a passage or a conversation deleted, mark a call's
  annotation among the items they drop as forgotten: its later revisions,
  which hold every moment's film, the forgotten ones included, make no card
  again, the sweep's neither. Keeping the moments after the stretch would
  need the helper to drop pieces it still finishes into every revision; the
  card goes whole rather than any of its film coming back. The pieces stay
  in the call's folder until its last revision, then go with it.
- **⌘Z keeps an annotation's rows beside its capture, out of its print**: a
  card that grew, had its keyframes made again or its film expired never
  makes an unrelated ⌘Z refuse, and no manifest is hashed at each edit. Only
  a step that removed the card holds its files, and its film only until its
  time is up; a card brought back past its 7 days comes back without film.
- **A modifier an app posted** (Universal Control, Screen Sharing, a KVM, the
  Accessibility Keyboard) keeps its 250 ms hold and its typing guard: the
  key's press is the latest of the keyboard's and the session's times, and
  when only the session saw it, the session's keystrokes are typing.
- **The viewer's ← → are its own**: the player's keys stand aside while a
  keyframe is open large.
- **The default draw key is checked at start**: annotating on, the key the
  default gives (⌃ now) gives way to the first free one when the dictation or
  the capture key holds it, as turning on does.
- **⌃ + scroll for macOS's Zoom** is taken by Zoom before any app: the helper
  never sees it, and zooming with ⌃ held would draw. Core reads Zoom's
  setting (`com.apple.universalaccess`, `closeViewScrollWheelToggle` and its
  modifiers) and Settings says so under the draw key when they meet.
- **The removal is remembered by the annotation's start** on the continuous
  clock, the helper's own key, and the card found again by it, whatever
  became of its conversation (regrouped, merged, cut). A removed card's
  latest revision waits on disk while ⌘Z can bring it back in this session,
  the call's folder with it; ⌘Z then grows the card with it. The sweep takes
  what still waits at the next start.
- Dismissed: main's SIGKILL 50 s after a call ended stays: the helper exits
  on its own 20 s after its input closes, itself closed at most 20 s after
  the call; the kill is for a helper that hangs. The stream stops when the
  call ends (`call` null), before the last revision is finished, so macOS's
  indicator goes then, not when the helper exits.

### After the fifth review (2026-12-17): removing a card hides it, forgetting deletes it

Each pass on removing, ⌘Z and forgetting an annotation that grows made new
faults, two of them leaks of film the user had forgotten. The model is now
two rules, each with one path:

- **✕ hides, never deletes.** It sets `context_annotations.removed_at_ms`
  (a new column, migration `annotation_removed`): the card is out of the
  conversation, its panel, agents, exports and search, its rows kept. It goes
  on growing during its call by the same path as a shown one. ⌘Z (and ⇧⌘Z)
  is an operation that shows (hides) it again as it is then: no rows put back
  over newer ones, no files held by the history, no print of its rows. Once
  no ⌘Z can show it (the step left the history: its 50 steps, a deletion
  that clears it, the next start), it is forgotten.
- **Forgetting deletes, now, on disk too.** A stretch erased (« Effacer les N
  dernières minutes », a passage, a conversation deleted, its audio taken),
  a removed card past any ⌘Z, or a revision reaching into a stretch erased
  meanwhile (checked against the tombstones as it grows, and before a first
  card is made) forgets the call's annotation: its rows go, it is remembered
  as forgotten by its start (no later revision, nor the sweep, makes it
  again), and core removes every piece and revision of that call from the
  helper's folder at once, its call still going or not.
- What the history captured of an annotation is only where it is pinned:
  ⌘Z of a pin or an unpin moves it in place, its span still reaching its
  last moment; its span's growth is out of the print, so a moment more never
  makes an unrelated ⌘Z refuse.

Removed with it: the revisions kept on disk for ⌘Z (`waiting`, `cardsBack`),
an annotation's rows beside each ⌘Z capture (`annotationRowsOf`,
`restoreAnnotation`, the snapshots' `annotations`), the files ⌘Z held for a
removed card, and the « removed » memory (only « forgotten » is remembered).

Also: a draw key chosen during a call is watched from then on; the keyboard's
times come first, the session's only when the keyboard does not hold the key
(a modifier an app posted), and a key-down an app posted is never typing when
the keyboard holds it; Zoom's gesture with its modifiers never written is
macOS's default, ⌃; the default draw key's check at start is off its path.

### After the sixth review (2026-12-17)

- **A removed card is gone for what read it.** An agent's read of an
  annotation is recorded (`annotation` among the kinds `readsOf` knows), a
  hidden annotation counts as gone for the discussions that read it (ADR
  027), and ✕ runs their erasing pass, as a deletion does; ⌘Z shows the card,
  never the discussions. A backup's copy leaves hidden cards out, their rows
  and files with them, and ✕ tells the backup a removal happened.
- **Forgetting goes by what an annotation filmed.** Deleting a stretch
  forgets an annotation whose film meets it on the continuous clock, pinned
  or not (« Désépingler » leaves it no span).
- **The helper is told, and its folder found.** Core writes a mark in a
  call's folder (`.annotation-start`, its annotation's start) at its first
  adoption, kept to the call's end: a forgetting finds the call's pieces even
  after core restarted. A new command, `forget` (core → main → every helper
  running), makes the helper drop all it holds of that annotation (stills,
  ink, windows, its pieces on disk), end a capture under way writing nothing,
  and start a new annotation at a next moment. Removing the film never
  throws: a folder written meanwhile is tried again 3 s later, then by the
  call's last revision or the sweep.
- **⌘Z holds a removed card by its item and its start**, never by an id
  that may come back as another item's; a card no step holds is forgotten
  after the edit under way, never inside it; a hidden card's files are served
  no more (a playback under way stops); a first revision over an erased
  stretch is checked as it is written.

### After the seventh review (2026-12-17)

- **An annotation's start means something only with its boot.** The
  continuous clock starts at zero at each start of the Mac: two annotations
  made at the same time after two starts share their `start_us`, and
  deleting a stretch forgot both. Every comparison now goes with the boot,
  read as a track run's chunks give it (their wall time less their
  continuous clock), two boots being one when they agree within a minute:
  deleting a stretch forgets only an annotation of that track run's boot; a
  call's card is found again in its episode, else in one of the same boot;
  the « forgotten » memory, the call's mark and the forget sent to the helper
  carry the boot (the helper is told only of one of this boot). Kept by a
  boot read from the chunks rather than a new column: no migration, and the
  chunks are the clock's own record.
- **A revision finishing as its annotation is forgotten leaves nothing.**
  Core checks « forgotten » before reading a revision's record, and removes
  its folder whatever is left of it; the helper marks the starts it forgot,
  and a revision of one ending later removes its keyframes, sheet and
  record before saying it ended (main still hears it, core refuses it).
- **A call's next annotation is never taken for the forgotten one.** After a
  forget, the helper names its next annotation `annotation-002` (its
  revisions starting again at r01). The call's mark holds a line per
  annotation (name, start, boot); removing a forgotten film removes that
  annotation's files only, and forgets this core's memory of it.
- The pointer's 60 Hz poll stops when a forget ends a stroke under way; a
  mark that cannot be written (a full disk) never stops an adoption, it is
  written at the next revision.

### After the eighth review (2026-12-17): equality by start, overlap in wall time

The boot read from chunks (seventh review) made new edge cases: the helper
not told when `kern.boottime` drifted from the chunks' reading, an annotation
missed when unpinned into another boot's track. Two rules replace it:

- **Equality is the start alone.** The « forgotten » memory, the call's
  mark, core's memory of a call's folder, the forget sent to the helper and
  finding a call's card again all go by the annotation's start on the
  continuous clock; another start of the Mac beginning at the same
  microsecond counts as the same, a collision taken as negligible. The card
  is found by its start even when its episode went (regrouped), the call's
  episode first.
- **Overlap is in wall time.** An annotation's wall start is read once, at
  its first adoption, from the call's microphone track (`wall_start_ms`, a
  new nullable column, migration `annotation_wall_start`); its end is that
  plus its length. A deleted stretch (its wall time from its own track), and
  a tombstone met as it grows or at its first revision, are compared with
  it, wherever its item sits since (which tombstones count, and how older
  annotations get their wall start: « After the ninth review »).
- **The call's track is chosen by wall time.** Among the episode's input
  tracks whose clock holds the start, the one whose wall time there is
  nearest the call's (now while it runs, its folder's time for one adopted
  later): the anchor takes that track only, and what was said is read
  through it, other tracks coming to its clock through wall time, never
  another start's track holding the same values.

Removed with it: the boot of a track, an item and an episode, the boot
comparison and the boot in the « forgotten » memory, the mark and core's
memory, and the condition on `kern.boottime` before telling the helper. The
sweep takes a call's latest annotation first, then its latest revision.

### After the ninth review (2026-12-17)

- **What forgets an annotation, exactly.** Deleting a stretch compares its
  wall time with an annotation's, never when the stretch is a phone
  recording's (ADR 032: the Mac's and the phone's deletions never reach each
  other; deleting the phone's copy of a meeting leaves the Mac's
  annotation). As it grows or at its first revision, it meets only a
  tombstone of every track (`all`: minutes erased) or one of a Mac track of
  its call's conversation (a passage deleted there): never one of another
  track, such as a site's audio a privacy rule took in another tab. This
  replaces « any tombstone, any scope » of the eighth review.
- **The call's track is the one that holds the start**: a track whose chunks
  reach it first (after a change of microphone, the new one), a track that
  may still be recording it (10 min past its last chunk) only when none
  does.
- **Wall times by the sample index**: 0.59 ms a call before (every chunk of
  the track scanned), 0.0016 ms after, over 8 h of chunks; and none is read
  when there is no annotation to compare.
- **Keyframes made again and a zoom** read what was said through the call's
  track near the annotation's own wall start, not now.
- **Annotations made before their wall start was kept** have it read from
  their call's track in their conversation, near when their card was made
  (its first moment's end), never from the track their item sits on now. One
  that still cannot be read is compared on the continuous clock with a track
  of its own conversation only. Filling never stops the layer's start.

### After the tenth review (2026-12-17)

- **One rule for what forgets an annotation**, when a stretch is deleted as
  when it grows: a deletion on a Mac track of its own conversation, or
  minutes erased (`all`, which reach it through its conversation too). A
  media episode of another tab deleted (a site at « Rien »,
  `dropRecordingsKeepingNothing`) never forgets it, whenever its next moment
  comes. A phone recording's deletion reaches a Mac's annotation only by the
  general rule of pinning (ADR 024): one pinned again on a sentence of the
  phone's goes with that passage, as any item pinned there.
- An annotation whose wall start could not be read is compared, as it grows
  too, on the continuous clock of its conversation's Mac tracks, never of the
  track its item sits on now.
- The call's track holds the start up to its last chunk's real end (its
  start plus its length), not a fixed margin.

## Questions for Téo

None open. The three questions of the second draft are answered above
(« Visible departures, as Téo settled them »).

## Consequences

- One gesture gives the conversation what was shown, timed with what was
  said by both sides. Agents see it as images, text and zooms.
- Sondine asks for Screen Recording, only when the user turns the setting
  on. Its film leaves out Sondine and the apps the user made private.
- The always-on path is unchanged. A recorded call with the setting on
  costs one helper watching the pointer, and Parakeet reading the
  microphone for the whole call (41 s of compute and 1.3 GB resident an
  hour). The screen is filmed, and macOS's indicator shows, only during a
  capture.
- A long call films only around what the user does or says, 10 s past the
  last of it. The film is kept 7 days, the rest as long as the
  conversation.
- Following Hex is a manual port with a file map and Hex's own tests.
  Updates are deliberate, never automatic.
