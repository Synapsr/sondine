# Upstream: Hex

`SondineAnnotate` and `sondine-annotate` port Hex's Annotate to Swift
(ADR 065). Hex is <https://github.com/anomalyco/hex>, MIT, Copyright (c) 2026
Christopher Langton; its license is `HEX-LICENSE` beside this file, and ships
in `Sondine Annotate.app/Contents/Resources`.

**Ported at:** `2bf034f` (2026-12-16).

Each ported file says so in its header. To follow Hex, run
`native/scripts/hex-upstream.sh <hex-checkout>`: it lists Hex's commits since
the one above that touch the files below, and their diff. Port what matters,
port the tests that came with it, then move the line above.

## Files

| Sondine                                     | Hex                                                                                                                                                        |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plan.swift`                                | `crates/capture-core/src/plan.rs`; the rate ceiling of `crates/capture-core/src/av_writer.rs`                                                              |
| `film-time.swift`                           | `crates/capture-core/src/time.rs`; `FirstFrame` of `crates/capture-core/src/session.rs`                                                                    |
| `candidate-buffer.swift`                    | `crates/capture/src/capture/candidates.rs`; the constants of `crates/capture/src/capture.rs`                                                               |
| `film-stop.swift`                           | the stop order of `crates/capture-core/src/session.rs`; `video_writer.rs`'s finish                                                                         |
| `film-manifest.swift`                       | `crates/capture-core/src/manifest.rs`                                                                                                                      |
| `screen-writer.swift`                       | `crates/capture-core/src/av_writer.rs` (screen input), `crates/capture-core/src/video_writer.rs`                                                           |
| `screen-film.swift`                         | `crates/capture-core/src/native.rs`, `crates/capture/src/capture/macos.rs`                                                                                 |
| `screen-access.swift`                       | the screen-access probe of `crates/capture/src/capture/macos.rs`                                                                                           |
| `film-schedule.swift`                       | none: Sondine's capture at once and its end after the quiet (ADR 065)                                                                                      |
| `draw-key.swift`                            | none: the draw key, its guards and the pointing phrases (ADR 065); `pure_shift_state` reused                                                               |
| `drawing.swift`                             | `src/capture_host/drawing.rs`; `crates/capture/src/hosted_input.rs`; `pure_shift_state` of `crates/capture/src/capture.rs`                                 |
| `ink.swift`                                 | `Stroke` and the interaction events of `crates/router/src/model.rs`; the ink rules of `crates/capture/src/capture.rs`                                      |
| `sketch.swift`                              | `crates/capture/src/sketch.rs` (shapes, marks, descriptions, ink smoothing); the fade and glow of `src/rune_ui/capture_capsule/ink.rs`                     |
| `annotation-record.swift`                   | none: one annotation's strokes, marks, events and pieces, before the finish writes Hex's `annotation.json`                                                 |
| `annotation-model.swift`                    | the shared types of `crates/router/src/model.rs` (`Keyframe`, the transcript, `TargetFrame`)                                                               |
| `keyframes.swift`                           | `crates/capture/src/keyframes.rs`; `keyframe_budget` of `crates/router/src/model.rs`; `settled_events`, `describe_event` of `crates/capture/src/sketch.rs` |
| `autocrop.swift`                            | `crates/capture/src/autocrop.rs` and `autocrop/`                                                                                                           |
| `window-log.swift`                          | `crates/capture/src/window_log.rs` (no window titles)                                                                                                      |
| `render.swift`                              | `crates/capture/src/render.rs`, `render/mark_badges.rs`; `freehand_outline` of `crates/capture/src/sketch.rs`                                              |
| `sheet-layout.swift`                        | `crates/capture/src/render/sheet_layout.rs`, `render_contact_sheet_for_duration`, `crates/capture/src/contact_sheet.rs`                                    |
| `zoom.swift`                                | `crates/capture/src/zoom.rs`                                                                                                                               |
| `frame-decoder.swift`                       | none: frames from Sondine's film pieces, with `AVAssetImageGenerator`                                                                                      |
| `hex-annotation.swift`                      | `ScrawlBundle` of `crates/router/src/model.rs`; the envelope of `crates/router/src/bundle.rs`                                                              |
| `annotation-finish.swift`                   | the finish of `crates/capture/src/pipeline.rs`                                                                                                             |
| `sondine-annotate/ink-overlay.swift`        | the overlay of `src/rune_ui/capture_capsule/ink.rs`, as an `NSPanel` drawn with Core Graphics                                                              |
| `sondine-annotate/annotation-session.swift` | the gesture's glue of `src/capture_host.rs` (`CaptureShortcut`, `as_pen`)                                                                                  |
| `Tests/SondineAnnotateTests/*`              | the tests of the files above, with their inputs and expected outputs                                                                                       |

## Not ported, and why

- `crates/capture-core/src/final_frame_hold*`: Sondine's writer appends the
  last frame again at the stop, so there is no sample table to patch.
- `SCRecordingOutput` (`Encoder::System`), microphone and system audio in the
  film, windows and regions as sources, several sources at once: Annotate
  films one display, with no sound (ADR 065).
- `plan.rs`'s `Names` and `Source` JSON: one film, its pieces named by
  `ScreenFilm`.
- `crates/router`, Windows, Linux, the iPhone mirror: out of scope (ADR 065).
- `hosted_input.rs`'s ⌘/⌃ chords (`key_input`, `key_name`): Sondine reads no
  keyboard (Téo, ADR 065). `drawing.rs`'s `PendingPen` (`hex annotate draw`),
  the laser, flags, pins made by clicks and accessibility labels (`on`):
  Annotate in Sondine has none of them.
- `src/capture_host/replay.rs` and `replay/sck.rs` (Labs › « Annotate last
  15 seconds », an `SCClipBufferingOutput`): its buffer kept macOS's
  recording indicator on for the whole call. Sondine films only during a
  capture, as Hex with that Lab off (ADR 065, 2026-12-16).
- `summary.md`, the clipboard hand-off, slim ZIPs and `agent_context.rs`:
  Sondine gives agents the sheet and a summary through MCP instead (ADR 065).
