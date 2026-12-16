import * as z from "zod";
import { BundleId } from "./primitives";
import { named } from "./registry";

// Annotating a call (ADR 065): main starts `sondine-annotate serve` while a
// call is recorded and the user has the setting on. The helper owns the key
// (⌃⌥⌘A), the film, the ink and the finish (keyframes, sheet, Hex's
// `annotation.json`); it has no microphone, no model and no database. Main
// tells it where to write, which apps to leave out of the film, which call is
// recorded, and, when it asks, what was said; the helper says what it is doing
// and when an annotation starts and is finished, so core adopts it.
//
//   main → helper   AnnotateCommand, one per line; closing stdin ends the
//                   helper (an annotation going on ends where it is)
//   helper → main   AnnotateEvent, one per line
//
// The flow of one annotation:
//
//   main    config {folder, excludedBundleIds}   once, then on each change
//   main    call {episodeId}                     a recorded call: the key exists
//   helper  started {annotation, startUs}        ⌃⌥⌘A: filming; core plans the anchor
//   helper  state {state, pen}                   filming, paused, buffering…
//   helper  words-request {request, …, fromUs, toUs}
//   main    words {request, transcript}          what was said, from core
//   helper  finished {annotation, folder, …}     keyframes and manifest written
//   main    call {episodeId: null}               the call's recording ended
//
// Times are microseconds on the continuous clock (`mach_continuous_time`), the
// clock Sondine's audio chunks are timed on (`chunks.continuous_us`). An annotation's folder is relative
// to the `config` folder, which lies in Sondine's data folder.

/** Longest line either way, newline excluded: a transcript of an hour, escaped. */
export const ANNOTATE_LINE_MAX = 4 * 1024 * 1024;
/** Longest path or name the wire carries, in code points. */
export const ANNOTATE_PATH_MAX = 1024;
/** Apps left out of the film at once. */
export const ANNOTATE_EXCLUDED_MAX = 512;
/** Words and segments a `words` answer carries at most. */
export const ANNOTATE_WORDS_MAX = 100_000;

const Microseconds = named(
  "AnnotateMicroseconds",
  "A time on the continuous clock, in microseconds, as Sondine's audio chunks are timed.",
  z.int().min(0),
);

/** An annotation, as the helper names it: its call's folder and its own, `call-…/annotation-001`. */
const AnnotationName = named(
  "AnnotationName",
  "An annotation, by its path under the config folder: plain segments, no `..`.",
  z
    .string()
    .min(1)
    .max(ANNOTATE_PATH_MAX)
    .regex(/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/u)
    .refine(
      (path) => !path.split("/").some((part) => part === "." || part === ".."),
      "no dot segments",
    ),
);

const Request = z.int().positive();

const Timed = z.strictObject({
  t0: z.int().min(0),
  t1: z.int().min(0),
  text: z.string().max(10_000),
});

/** What was said over an annotation, ms from its `fromUs`, speakers' names in the text. */
export const AnnotateTranscript = named(
  "AnnotateTranscript",
  "What was said during an annotation, from the conversation's transcript (ADR 065).",
  z.strictObject({
    segments: z.array(Timed).max(ANNOTATE_WORDS_MAX),
    words: z.array(Timed).max(ANNOTATE_WORDS_MAX),
    /** Word times were spread over their segment (a transcript without word times). */
    estimated: z.boolean(),
  }),
);
export type AnnotateTranscript = z.output<typeof AnnotateTranscript>;

export const AnnotateCommand = named(
  "AnnotateCommand",
  "One line main sends sondine-annotate.",
  z.discriminatedUnion("type", [
    /** Where the film goes (in Sondine's data folder), and the apps the film leaves out. */
    z.strictObject({
      type: z.literal("config"),
      folder: z.string().min(1).max(ANNOTATE_PATH_MAX),
      excludedBundleIds: z.array(BundleId).max(ANNOTATE_EXCLUDED_MAX),
      /**
       * The annotation key as Raccourcis keeps it, by what it types (« Control+Alt+Mod+A »:
       * Mod is ⌘); null when the user unbound it. The helper finds the key typing its last
       * part on the current layout.
       */
      shortcut: z
        .string()
        .min(1)
        .max(64)
        .regex(/^((Control|Alt|Shift|Mod)\+)+[^+\s]$/u)
        .nullable(),
    }),
    /** The recorded call, by its episode; null when none is (the key goes, the call's film ends). */
    z.strictObject({ type: z.literal("call"), episodeId: z.int().positive().nullable() }),
    /** Answers a `words-request`. */
    z.strictObject({ type: z.literal("words"), request: Request, transcript: AnnotateTranscript }),
    /** The island's pen, on or off. */
    z.strictObject({ type: z.literal("pen"), on: z.boolean() }),
    /** ✕ confirmed on the island: the annotation ends and nothing of it is kept. */
    z.strictObject({ type: z.literal("discard") }),
  ]),
);
export type AnnotateCommand = z.output<typeof AnnotateCommand>;
export type AnnotateCommandType = AnnotateCommand["type"];
export const ANNOTATE_COMMAND_TYPES: readonly AnnotateCommandType[] = AnnotateCommand.options.map(
  (option) => option.shape.type.value,
);

export const ANNOTATE_STATES = ["off", "buffering", "filming", "paused"] as const;

export const AnnotateEvent = named(
  "AnnotateEvent",
  "One line sondine-annotate sends main.",
  z.discriminatedUnion("type", [
    /** Running, waiting for its `config`; `screen`: may it film the screen now. */
    z.strictObject({ type: z.literal("ready"), screen: z.enum(["granted", "refused"]) }),
    /** After each `call` with an episode: the key's fate (`taken` by another app, `refused` by macOS). */
    z.strictObject({ type: z.literal("key"), status: z.enum(["ok", "taken", "refused"]) }),
    /** What the film does now, and whether the pen is on. */
    z.strictObject({ type: z.literal("state"), state: z.enum(ANNOTATE_STATES), pen: z.boolean() }),
    /** ⌃⌥⌘A: an annotation began, filmed from `startUs`. */
    z.strictObject({
      type: z.literal("started"),
      annotation: AnnotationName,
      episodeId: z.int().positive(),
      startUs: Microseconds,
    }),
    /** What was said between two times, for the keyframes; answered by `words`. */
    z.strictObject({
      type: z.literal("words-request"),
      request: Request,
      annotation: AnnotationName,
      episodeId: z.int().positive(),
      fromUs: Microseconds,
      toUs: Microseconds,
    }),
    /** Finished: its folder holds `annotation.json`, `frames/` and the sheet; its film is beside. */
    z.strictObject({
      type: z.literal("finished"),
      annotation: AnnotationName,
      episodeId: z.int().positive(),
      startUs: Microseconds,
      endUs: Microseconds,
    }),
    /** ✕ confirmed: nothing of it is kept. */
    z.strictObject({ type: z.literal("discarded"), annotation: AnnotationName }),
    /**
     * Something failed: `screen` (Screen Recording refused), `disk` (no room),
     * `film` (the film stopped), `finish` (no keyframes were made).
     */
    z.strictObject({
      type: z.literal("failed"),
      reason: z.enum(["screen", "disk", "film", "finish"]),
      annotation: AnnotationName.nullable(),
    }),
  ]),
);
export type AnnotateEvent = z.output<typeof AnnotateEvent>;
export type AnnotateEventType = AnnotateEvent["type"];
export const ANNOTATE_EVENT_TYPES: readonly AnnotateEventType[] = AnnotateEvent.options.map(
  (option) => option.shape.type.value,
);
