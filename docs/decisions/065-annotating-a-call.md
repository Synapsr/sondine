# 065 — Annotating a call: the screen filmed while you speak, ⇧ to draw, after Hex

Status: Proposed — 2026-12-16 (draft, phase 1: study and decision, no
product code). Builds on ADR 024 (context added to a conversation), ADR 053
(context through the notch), ADR 061 (calls from any app), ADR 060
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
moving the line. Hex's unit tests for shapes, marks, keyframes, pure ⇧,
the drawing state, the sheet layout and the plan become Swift tests, with
the same inputs and the same expected outputs. A port that drifts fails
them.

**What changes from Hex, and why:**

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
- **No second audio.** See « The sound » below.
- **No event tap.** See « The gesture » below.
- **Ink drawn with Core Graphics** rather than Hex's CPU rasterizer, with
  its widths, colour and fade.
- **JPEG and PNG images**, as ADR 024's previews (1,568 px, q80, no
  metadata), not WebP: Hex re-encodes WebP as PNG for some agents anyway.

### The gesture

Available only **while a call is recorded** (`call.episode`, ADR 053's
rule) and the setting is on. Otherwise the key does not exist.

1. **⌃⌥⌘A** (« Annoter »). A tap starts filming the display under the
   pointer. Filming starts when the key comes up, as in Hex. The island
   turns to **recording**: a red dot, the time, ✕.
2. **Draw** with ⇧ alone. A ⇧ left over from the chord must come up once
   (`pure_shift_state`, ported as is). Or hold ⌃⌥⌘A for 250 ms or more:
   the pointer draws until the key comes up. The ink shows in red on
   screen, holds 650 ms, then fades. Clicks still reach the app.
3. **End** with a tap on ⌃⌥⌘A (presses within 400 ms of the start are
   ignored), or ✕ then « Supprimer ? » (4 s) to throw it away. The
   annotation also ends when the call's recording ends, at 30 minutes
   (the island says so 1 minute before), when the Mac sleeps or locks, on
   a display change, or when listening is paused.
4. **After.** The island says « Annotation ajoutée » for 2.5 s, as ADR 053
   does. The helper finishes the film, the keyframes, the ink drawn onto
   them and the sheet, then hands them to core (below). A failure says
   « Annotation non enregistrée » with its reason (« Autorisez
   l'enregistrement de l'écran », « Plus assez d'espace »).

⎋ while armed (before filming starts) cancels. As in Hex, ⎋ during filming
only ends a hold-to-draw.

**How the helper hears it, with no new permission:**

- **The key** is a Carbon hot key (`RegisterEventHotKey`), registered only
  while a call is recorded and the setting is on. Carbon gives both press
  and release, which tap-or-hold needs. Electron's `globalShortcut` gives
  the press only. This is ADR 053's and ADR 056's way: no Accessibility, no
  Input Monitoring. With a password field in front, macOS sends no hot
  key, so no annotation starts.
- **⇧ and the pointer**, during filming only:
  - global `NSEvent` monitors for mouse-moved and dragged events (no
    permission, ADR 053);
  - the modifiers read on each event from `NSEvent.modifierFlags`, which
    needs no permission either;
  - a 60 Hz timer, only while a stroke is open, to end it when ⇧ comes up
    without a move.
    Hex uses an event tap with Accessibility. Sondine needs neither: the
    helper never keeps or changes an event, it only reads where the pointer
    is.
- Clicks and ⌘/⌃ chords are timed as events, as in Hex (they make
  keyframe candidates), through the same mouse monitors. Typed text is
  never read.

To verify in the first PR: monitors and `modifierFlags` without
Accessibility on macOS 27, on a signed build. If they need a permission, the
helper takes Hex's listen-only tap and the setting asks for Input
Monitoring too. The ADR is then amended.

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
    system audio) and Hex's tile to drag, ported from
    `permission_guide.m` without the private `TCCAccessPreflight`: the
    probe below says when it is granted.
- **Probe.** `CGPreflightScreenCaptureAccess` keeps its launch-time answer,
  so the probe is Hex's: a 64×40 `SCScreenshotManager` shot in a fresh
  `sondine-annotate probe` process. It runs when Settings shows and when
  the switch turns on, at most every 2 s. It tells « granted », « refused »
  and « granted, relaunch needed ».
- **Withdrawn later.** The next annotation fails with « Autorisez
  l'enregistrement de l'écran » and Settings says so. The switch stays on.
- **No other permission.** No microphone (the audio is `sondine-audio`'s),
  no Accessibility, no Input Monitoring. macOS may remind the user from
  time to time that Sondine can see the screen (macOS 15's periodic
  confirmation); the first PR notes what macOS 27 does.
- The anonymous report gains nothing (ADR 042). `annotation.setEnabled`,
  `annotation.status` and the internal hand-off are « never » in
  `USAGE_RULES`.

### What is recorded, and where

- **Filmed:** the display under the pointer at the press. ScreenCaptureKit
  is asked for 60 fps; it sends a frame only when the screen changes. The
  long edge is 2,560 px at most, H.264, cursor drawn, no sound.
- **Left out of the film**, through `SCContentFilter` (applications and
  windows, not `sharingType`, which ScreenCaptureKit ignores, ADR 025):
  - every Sondine process, the window, the island and the ink overlay;
  - macOS's own prompts, as in Hex;
  - **the apps in a private zone** (ADR 029, « Une app »), whatever its
    outcome: their windows are left out of the frames.
- **Where.** The helper is sandboxed (App Sandbox, the application group,
  no network, no file access outside the group). It writes into
  `<data>/annotations/staging/<id>/`. When done, core adopts the files as
  ADR 024's context files, `<data>/context/<sha256>`:
  - the film (`video/mp4`);
  - each keyframe with its ink (`image/jpeg`, or PNG where it is
    lossless);
  - the sheet.
    So one collection, one deletion path, one backup path cover them.
    Staging is emptied at each start, like the context's.
- **The manifest.** The helper writes Hex's `annotation.json`
  (`formatVersion: 1`) in staging, published last by an atomic rename.
  Core reads it and keeps in a new table, `context_annotations`, one row
  per item:
  - the strokes (Hex's `[x, y, dt]` triples, as a blob);
  - the marks and their sentences, and the keyframes (time, file, marks);
  - the target (display size, scale), the clock pair, the film's offset
    and duration.
    The rest of the manifest is not kept: transcript fields, routing,
    destination.
- **Size.** On a static screen, a few MB a minute; on scrolling text, up
  to Hex's caps (about 2 MB/s at 1440p). A minute is 120 MB at most. A
  copy needs its size plus 512 MiB free, as ADR 024's. At the start the
  helper needs 2 GiB free, or the island says « Plus assez d'espace » and
  nothing films.

### The anchor

- An annotation is a context item of a new kind, **`annotation`**, added
  to `context_kinds`.
- It is anchored and pinned at once:
  - **anchor**: the microphone's track run at the press,
    `(track_run_id, anchor_sample)`;
  - **span**: the press to the end on that track (`span_start`,
    `span_end`). The span is where the strokes happen.
- **The clock.** At the start, the helper reads `mach_absolute_time` and
  `mach_continuous_time` together. Frame and pointer times (host time) are
  turned into continuous time with that pair; no sleep happens inside an
  annotation, which ends when the Mac sleeps. Core maps continuous time to
  the track's samples with the chunk records, as it aligns tracks
  (architecture §3).
- **Adding** follows ADR 024. The anchor is planned when the helper says
  the annotation started, on the episode `call.episode` named, and checked
  again in the add's transaction. A call whose episode was deleted
  meanwhile refuses the add and the files are collected.
- **Splits, merges, regrouping, settling, ⌘Z:** as any pinned item. A
  tombstone meeting the span deletes it (below).

### The sound: Sondine's own tracks, no second recording

Hex records the microphone to `audio.wav` because it has nothing else.
Sondine already keeps, for the same minutes:

- the user's voice (microphone) **and** the far side (the call's app);
- on tracks timed on the same continuous clock the annotation uses;
- transcribed, with word times (`segments.words`), voices named,
  corrections applied.

So the annotation records no audio, and **links strokes to words through
Sondine's segments**, read when the annotation is shown, not frozen at
the end:

- Each keyframe's « said » is Hex's rule (`said_per_keyframe`): from the
  clause holding its moment to the next keyframe. It is computed by core
  from the segments of both tracks over the span, with the speaker's name
  (« Téo : … », « Marie : … »).
- A transcript that comes later (near-live, a deferred job, the Cloud), a
  correction, a reanalysis or a voice named later shows in the annotation
  with no code of its own.
- The film plays **with the conversation's audio** through the existing
  player (below), so it has the call's both sides, levelled (ADR 054),
  which Hex's mic-only film lacks.
- Private zones and retention already apply to that audio and text. Hex's
  parallel copy would have escaped them: a « Texte seul » zone would have
  left a WAV behind.
- Costs avoided: a second microphone stream during the call (Hex's
  `audio.wav`), a second transcription and its model, the lag correction.

What it costs: before the call is transcribed, keyframes have no words
yet, and the window shows « Transcription en attente ». Hex's spoken cue
words (« look », « here ») cannot pick keyframes at the end, since the
words come later. Marks, clicks and scene changes choose them, which
Hex's own tests show cover most of the cases. Cue words are left out of
the first version.

### Shown and played in the conversation

- **In the Contexte strip** (ADR 024): a card with the sheet as its
  thumbnail, the time in the recording (« 12:40 », which scrolls to it),
  the length and the number of marks. The transcript marks the sentences
  of its span with its pin.
- **Opened:** a panel in the conversation (not another app). It holds:
  - the film in a `<video>` element, from `sondine-media://annotation/<itemId>`,
    streamed by bounded ranges from core through main like episode audio,
    never cached (architecture §11). Main accepts `video/mp4` on that
    route only;
  - the ink drawn over the film from the vectors (an SVG layer), each
    stroke at its time with its 650 ms hold and fade;
  - the conversation's audio, played by the player at the matching time.
    The film follows the player's clock: play, pause, seek and speed are
    the player's;
  - under the film, the keyframes with their number, time and « said ».
    A click seeks there. Below them, the marks' sentences and the
    transcript of the span;
  - « Ouvrir les images » opens the sheet. « Retirer » removes the item;
    ⌘Z brings it back (ADR 017).
- **Audio expired** (30 days, ADR 015): the film plays silent, the text
  stays. **Film expired** (below): the keyframes and the sheet stay, and
  the panel shows them in place of the film.

### Agents, MCP and export

- **`get_episode`** lists the annotation in `context` (ADR 024's fields).
  It adds:
  - `annotation`: start and end (Unix ms, local time), length;
  - the marks' sentences;
  - the keyframes, each with its time and its « said » with speakers.
    No coordinates beyond the marks' sentences.
- **`get_context_item`** on an annotation gives:
  - the contact sheet as MCP image content (1 MiB at most, ADR 024);
  - a text in Hex's `summary.md` form (`#N (M:SS) « said »`, the marks),
    built by core at read time.
    A new optional `frame` argument (1-based) gives one keyframe with its
    ink instead of the sheet. The film never reaches an agent, as audio
    never does (ADR 024).
- **Export.**
  - Markdown: in « Contexte », the annotation by time and length, then its
    keyframes' times and « said », and its marks.
  - JSON (`sondine.transcript/2` and `sondine.day/2`): `context` items of
    kind `annotation` carry the same fields. The `/2` schemas take a new
    kind as data; the first PR checks that they are not strict on
    `kind`.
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
- **The film follows the conversation's audio.** It expires 30 days after
  the episode closes (ADR 015), with that audio, in the same job. Its
  hash leaves the row (`video_expired_at`), and the file is collected.
  « Garder l'audio » on the conversation keeps the film too.
- **The disk cap.** Films count in ADR 015's archived audio cap (20 GiB),
  oldest first, as audio does. Keyframes, the sheet, the strokes and the
  marks stay like text, until the user deletes them.
- **Hex's 7 and 30 days are not copied.** In Sondine the context lives as
  long as its conversation, and the heavy part as long as its audio. One
  rule for the user.

### Private zones (ADR 029)

- No recorded call, no annotation: a zone that keeps nothing of a call
  (« Rien » on its app, « Appels et réunions ») leaves no `call.episode`,
  so the key does not exist.
- A zone that takes the **audio** (« Texte seul ») takes the **film**
  too, when it takes the audio. The keyframes, sheet and strokes are kept
  as text is.
- A zone that takes the **text** (« Audio seul ») takes the keyframes'
  « said » (there is none to show). The images stay: they are the
  user's gesture, not a transcription.
- « Effacé après N jours » and a site left out (ADR 023) delete the
  annotation with its conversation.
- Apps in any zone are left out of the frames (above).

### What runs when

- **Setting off:** nothing. No helper, no hot key.
- **Setting on, no recorded call:** nothing.
- **Setting on, during a recorded call:** `Sondine Annotate.app` runs
  idle, holding one Carbon hot key, with no monitor, no stream and no
  timer. Main starts it with the call's recording and ends it after
  (stdin EOF, as the other helpers). Its target is under 15 MiB and
  0 wakeups/s idle; the first PR measures it.
- **During an annotation:**
  - one `SCStream` on one display, one `AVAssetWriter` on the hardware
    encoder;
  - a downscaled still every 220 ms into a buffer bounded at 384 MB, as
    Hex's;
  - the mouse monitors, the overlay redrawing at 60 Hz while ink shows,
    100 ms otherwise.
- **After an annotation:** decoding the chosen keyframes, drawing the ink,
  the sheet, the manifest. Then the helper idles again. The capture path
  (`sondine-audio`) is not touched at any time.

### Measures, during an annotation

`sondine-meter` over every PID involved: `sondine-annotate`, and the
system's `replayd` and `WindowServer` deltas, which carry ScreenCaptureKit.
The results go to `bench/results/annotation-<date>.md`. Each is measured
over 2 minutes in four scenes:

- a still slide;
- scrolling text;
- a video playing;
- the same three on a 5K external display.

On the MacBook Air M5, on AC and on battery, it reports:

| Measure                                         | Target to confirm       |
| ----------------------------------------------- | ----------------------- |
| Helper idle during a call: footprint, wakeups/s | ≤ 15 MiB, ≤ 0.1         |
| Helper while filming: CPU mean, footprint peak  | ≤ 8 %, ≤ 200 MiB        |
| `replayd` + `WindowServer` delta: CPU           | recorded, no target yet |
| System power delta while filming                | ≤ 1.5 W                 |
| Press to first frame                            | ≤ 300 ms                |
| End tap to « Annotation ajoutée » (1 min)       | ≤ 3 s                   |
| Film size per minute, per scene                 | recorded                |
| IOSurface growth over 50 annotations (Hex's)    | < 4 MiB                 |
| `sondine-audio` during an annotation            | unchanged within noise  |

Targets become the measures plus 15 %, as the always-on budget does
(architecture §5).

### What is not copied

- The router, OpenCode, sending to coding agents, retries, the outbox, the
  receipts, the clipboard and « Paste Last » hand-off. The context goes
  into the conversation; agents read it through MCP.
- Hex's audio and transcription (above), and its spoken cue words.
- Windows, Linux, the iPhone mirror, region and window modes (the display
  under the pointer only), system audio in the film, the pen toggle, the
  laser and flags, zoom on demand, slim ZIPs, the Captures window.
- Autocrop, in the first version. The panel shows whole frames; an agent
  gets them whole. Its port (1.8k lines, and it needs a window log) is a
  later decision, if the sheets turn out too wide to read.
- `.hexannotation` folders on disk. The manifest's format is kept, so a
  later export of one annotation as a Hex package is possible, but that
  is not part of this decision.

### Translations and the change note

- Every word (the setting, the help, the island's states, the panel, the
  failures, Raccourcis' entry) in French and English through Paraglide.
  The island's words come from main with each `show`, as ADR 053's.
- `changes/annotate-calls.md`, `type: new`, in the last PR. A draft:
  « Pendant un appel, ⌃⌥⌘A filme l'écran pendant que vous parlez ; ⇧ pour
  dessiner. Le film, vos traits et les images clés vont dans le contexte
  de la conversation, au bon moment. »

### Pull requests

| #   | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Estimate |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 1   | **Filming core and spikes.** `SondineAnnotate`: the plan (sizes, encoder caps, `cc/plan.rs`), `SCStream` and writer, stop order and timeouts, final frame, clock pair, the stills buffer; `sondine-annotate probe` and `permissions request`; `Sondine Annotate.app` staged, sandboxed and checked by `check-package.mjs`; `UPSTREAM.md`, `HEX-LICENSE`, `hex-upstream.sh`. Spikes on a signed build: ScreenCaptureKit under App Sandbox with the group, TCC credited to Sondine, monitors and `modifierFlags` without permission, macOS 27's periodic prompt. | 4 days   |
| 2   | **Gesture and ink, with the lab.** The Carbon key's tap-or-hold, pure ⇧, strokes, the overlay and its fade, shapes and marks (`sketch.rs`), each with Hex's tests ported. `dev:annotate-lab` (below).                                                                                                                                                                                                                                                                                                                                                          | 4 days   |
| 3   | **The finish.** Keyframe selection (`keyframes.rs` without cue words), frames decoded from the film, ink drawn with Core Graphics, the sheet's layout (`render/sheet_layout.rs`), the manifest written and published atomically; Hex's tests ported.                                                                                                                                                                                                                                                                                                           | 3–4 days |
| 4   | **Wire, main and core.** `annotate-messages` in `packages/protocol` with golden fixtures for both sides; main starts the helper during a recorded call; core: the `annotation` kind, `context_annotations`, the migration, the anchor from the clock pair, adoption of the staging files, deletion, settling, orphans, retention with the audio, zones, ⌘Z.                                                                                                                                                                                                    | 4–5 days |
| 5   | **Settings, permission and island.** The switch and its permission flow, the probe, the tile to drag, Raccourcis' entry (`shortcut-rules.ts`, core's clash checks with the dictation's keys), the island's recording, warning and outcome states, translations.                                                                                                                                                                                                                                                                                                | 3 days   |
| 6   | **In the conversation.** The card, the panel, the film on `sondine-media:` with the ink layer, synced to the player, keyframes with their « said » from both tracks, the transcript's pins, the design system page.                                                                                                                                                                                                                                                                                                                                            | 3–4 days |
| 7   | **Agents and export, then the note.** `get_episode`, `get_context_item` (sheet, `frame`, the summary text), Markdown and JSON exports, the measures in `bench/results/`, architecture §2 and §11, `changes/annotate-calls.md`.                                                                                                                                                                                                                                                                                                                                 | 2–3 days |

About 23 to 27 days of work in all. PRs 2 and 3 can go in parallel once 1
is in; 6 and 7 once 4 is in.

### Tests

- **Swift** (`pnpm test:native`): Hex's tests, ported with their inputs
  and outputs:
  - pure ⇧ and the drawing state (16);
  - shapes and marks (23);
  - keyframes (32);
  - the sheet's layout and rendering (15);
  - the plan's sizes and caps (8);
  - the stop order (18, against a fake stream).
    Also: the writer on synthetic `CVPixelBuffer`s, checked for the final
    frame at the stop time, the offset and the duration; the clock pair's
    conversion; the manifest's atomic publish. No real screen and no real
    capture in the repository: fixtures are drawn by the tests.
- **Protocol**: golden fixtures read by Swift and TypeScript, as the
  others.
- **Core** (vitest, synthetic rows):
  - anchor and span from continuous times;
  - adding refused when the episode changed;
  - adoption from staging, deletion by a tombstone, settling, the orphan
    sweep;
  - the film expiring with the audio, and with « Texte seul »;
  - « said » per keyframe from segments with words on two tracks;
  - `get_context_item`'s sheet, `frame` and text;
  - the exports.
- **Renderer**: the card and the panel on the design system page; the ink
  layer's timing; the film following the player.
- **Signed build** (first PR, recorded in the ADR): the four spikes above.
  `check-package.mjs` asserts the helper's entitlements (sandbox, group,
  no network).

### A lab to try the gesture before merging

`pnpm --filter @sondine/desktop dev:annotate-lab`
(`scripts/dev-annotate-lab.mjs`), after the dictation lab:

- a data folder of its own (`~/.sondine-annotate-lab`);
- the protocol fake of `sondine-audio`, so no second capture helper. It
  speaks every two seconds on the microphone and the far side;
- a fake call with its recording, started from the lab's HUD, and the
  notch lab's island;
- the **real** `sondine-annotate`, on the real screen, with Screen
  Recording credited to the development build.

Téo presses ⌃⌥⌘A, draws, ends, and finds the annotation in the fake call's
conversation with the invented words. It never opens Sondine's container
or `Sondine Dev`, never changes `capture.paused` and starts no second
dictation helper. It arrives with PR 2 (filming, ink, the raw film and
strokes) and grows with each PR. As the flow lab does, it reaches no
network.

## Questions for Téo

1. **How long the film is kept.** Recommended: as long as the
   conversation's audio (30 days, inside its disk cap), keyframes and
   sheet for as long as the conversation. Hex keeps the film 7 days and
   everything 30.
2. **The longest annotation.** Recommended: 30 minutes, the island
   warning one minute before. Hex allows hours.
3. **Apps in a private zone left out of the film.** Recommended: yes,
   whatever the zone's outcome.
4. **Recording shown in the island**, rather than Hex's capsule at the top
   of the screen. Recommended: the island, which is already there for the
   call.

## Consequences

- One gesture gives the conversation what was shown, timed with what was
  said by both sides, and agents see it as images and text.
- Sondine asks for Screen Recording, only when the user turns the setting
  on. Its film leaves out Sondine and the apps the user made private.
- The always-on path is unchanged. A recorded call with the setting on
  costs one idle helper.
- The film is the heaviest thing Sondine keeps. It shares the audio's
  lifetime and disk cap.
- Following Hex is a manual port with a file map and Hex's own tests.
  Updates are deliberate, never automatic.
