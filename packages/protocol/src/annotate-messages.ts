import * as z from "zod";
import { BundleId } from "./primitives";
import { named } from "./registry";

// Annotating a call (ADR 065): main starts `sondine-annotate serve` while a
// call is recorded and the user has the setting on. The helper owns the keys
// (⌃⌥⌘A, the draw key), the film, the ink and the finish (keyframes, sheet,
// Hex's `annotation.json`); it has no microphone, no model and no database.
// Main tells it where to write, which apps to leave out of the film, which
// call is recorded, what the live model hears on the microphone (for the
// pointing phrases), and, when it asks, what was said; the helper says when a
// capture starts and when its annotation is finished, so core adopts it.
//
//   main → helper   AnnotateCommand, one per line; closing stdin ends the
//                   helper (an annotation going on ends where it is)
//   helper → main   AnnotateEvent, one per line
//
// The flow of one annotation:
//
//   main    config {folder, excludedBundleIds, shortcut, drawKey}   once, then on each change
//   main    call {episodeId}                     a recorded call: the keys exist
//   main    heard {words}                        the microphone's live words, as they come
//   helper  started {annotation, startUs}        a capture: the key, a stroke, a phrase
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
/** Words a `heard` line carries at most. */
export const ANNOTATE_HEARD_MAX = 2_000;

/**
 * The draw key's parts (ADR 065): a modifier on either side, one side of it,
 * or Fn (🌐). Read from each pointer event's flags: no permission.
 */
export const DRAW_KEY_PARTS = [
  "shift",
  "left-shift",
  "right-shift",
  "control",
  "left-control",
  "right-control",
  "option",
  "left-option",
  "right-option",
  "command",
  "left-command",
  "right-command",
  "fn",
] as const;
export type DrawKeyPart = (typeof DRAW_KEY_PARTS)[number];

/** The modifier a part names, whatever its side. */
export function drawKeyModifier(part: DrawKeyPart): string {
  return part.replace(/^(left|right)-/u, "");
}

/** `shift`, `right-option`, `control+option`: one to four parts, each modifier once. */
export function parseDrawKey(value: string): readonly DrawKeyPart[] | null {
  const parts = value.split("+");
  if (parts.length < 1 || parts.length > 4) return null;
  const known: DrawKeyPart[] = [];
  for (const part of parts) {
    const found = DRAW_KEY_PARTS.find((candidate) => candidate === part);
    if (found === undefined) return null;
    known.push(found);
  }
  const modifiers = new Set(known.map(drawKeyModifier));
  return modifiers.size === known.length ? known : null;
}

export const DrawKeyWire = named(
  "AnnotateDrawKey",
  "The key held to draw (ADR 065): modifiers only, e.g. shift, right-option, control+option.",
  z
    .string()
    .min(1)
    .max(64)
    .refine((value) => parseDrawKey(value) !== null, "a draw key"),
);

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
      /** The key held to draw; null when the user unbound it. */
      drawKey: DrawKeyWire.nullable(),
    }),
    /** The recorded call, by its episode; null when none is (the keys go, a capture ends). */
    z.strictObject({ type: z.literal("call"), episodeId: z.int().positive().nullable() }),
    /**
     * A call's annotation forgotten, by its start on the continuous clock (`started`'s
     * `startUs`): the helper drops everything it holds of it (stills, ink, windows, pieces),
     * stops a capture under way writing nothing, and starts afresh at a next moment.
     */
    z.strictObject({ type: z.literal("forget"), startUs: Microseconds }),
    /**
     * What the live model just read on the call's microphone, in time order:
     * the helper looks for a pointing phrase (« regarde ici ») in it.
     */
    z.strictObject({
      type: z.literal("heard"),
      words: z
        .array(
          z.strictObject({
            startUs: Microseconds,
            endUs: Microseconds,
            text: z.string().max(10_000),
          }),
        )
        .max(ANNOTATE_HEARD_MAX),
    }),
    /** Answers a `words-request`. */
    z.strictObject({ type: z.literal("words"), request: Request, transcript: AnnotateTranscript }),
  ]),
);
export type AnnotateCommand = z.output<typeof AnnotateCommand>;
export type AnnotateCommandType = AnnotateCommand["type"];
export const ANNOTATE_COMMAND_TYPES: readonly AnnotateCommandType[] = AnnotateCommand.options.map(
  (option) => option.shape.type.value,
);

/** What a `trace` line says happened (ADR 065): events and times, never a word or an image. */
export const ANNOTATE_TRACE_EVENTS = [
  "capture-start",
  "stream-start",
  "capture-end",
  "piece",
  "no-film",
  "phrase-heard",
  "capture-dropped",
  "draw-key",
] as const;
/** Its detail: a capture's trigger, why it ended, or why it has no film. */
export const ANNOTATE_TRACE_DETAILS = [
  "key",
  "stroke",
  "phrase",
  "quiet",
  "end",
  "screen",
  "film",
  "press-seen",
  "ink-started",
  "refused-click",
  "refused-drag",
  "refused-scroll",
  "refused-typing",
  "posted-keystroke",
  "refused-chord",
  "too-short",
] as const;

export const AnnotateEvent = named(
  "AnnotateEvent",
  "One line sondine-annotate sends main.",
  z.discriminatedUnion("type", [
    /** Running, waiting for its `config`; `screen`: may it film the screen now. */
    z.strictObject({ type: z.literal("ready"), screen: z.enum(["granted", "refused"]) }),
    /** After each `call` with an episode: the key's fate (`taken` by another app, `refused` by macOS). */
    z.strictObject({ type: z.literal("key"), status: z.enum(["ok", "taken", "refused"]) }),
    /** A capture began (the key, a stroke, a pointing phrase), filmed from `startUs`. */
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
    /**
     * The call's annotation, finished again with one more moment: `annotation` names this
     * revision's folder (`annotation.json`, `frames/`, the sheet), the film's pieces beside it.
     * One annotation per call grows this way (ADR 065); `final` once the call ended and no
     * revision will follow, so core may take the pieces and clear the call's folder.
     */
    z.strictObject({
      type: z.literal("finished"),
      annotation: AnnotationName,
      episodeId: z.int().positive(),
      startUs: Microseconds,
      endUs: Microseconds,
      final: z.boolean(),
    }),
    /**
     * Once a call ended, whether its last revision is `coming` (being finished, its words to
     * ask) or none will (the call made no annotation, or its last capture was thrown away):
     * main keeps the helper's input open for its words until then (ADR 065).
     */
    z.strictObject({ type: z.literal("last-revision"), coming: z.boolean() }),
    /**
     * For the local diagnostics only (`diagnostics/annotate.jsonl`): a capture started (and by
     * what), its stream started (`ms` after the trigger), it ended (and why, `ms` long), its
     * piece (`ms` of film), a capture with no film, a pointing phrase heard (`ms` after it was
     * said). Never a word, an app or an image.
     */
    z.strictObject({
      type: z.literal("trace"),
      event: z.enum(ANNOTATE_TRACE_EVENTS),
      detail: z.enum(ANNOTATE_TRACE_DETAILS).nullable(),
      ms: z.int().min(0).nullable(),
    }),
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
