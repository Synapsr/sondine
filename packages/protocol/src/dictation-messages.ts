import * as z from "zod";
import { BundleId, Uuid } from "./primitives";
import { named } from "./registry";

// Dictation by Sondine (ADR 056): main starts `sondine-dictation` while the
// switch is on. The helper owns the key, the paste, the sounds and the
// indicator; it has no model, no microphone and no database. Main tells it
// which shortcuts to hold, what the indicator shows and which text to deliver; the
// helper says when a dictation starts, stops or is cancelled, and how the
// text went. Every word comes from main, translated: the helper has no
// strings of its own.
//
//   main → helper   DictationCommand, one per line; closing stdin ends the
//                   helper (a recording going on is simply dropped)
//   helper → main   DictationEvent, one per line
//
// The flow of one dictation:
//
//   helper  start {id, app}             the gesture began; the helper shows the
//                                       capsule (recording) and plays « Tink »
//   main    indicator {id, recording}   every 100 ms: the level, the text so far
//   helper  stop {id}                   the gesture ended; « Pop », three dots
//   main    deliver {id, text, output}  or `flash` (« Rien entendu », « Erreur »)
//   helper  delivered {id, outcome, app} pasted (the capsule goes), or « Copié »
//
// A gesture may end without a dictation: `cancel {id, reason}` (a press under
// 300 ms, ⎋ held, another key pressed with the one key alone). A second chord,
// « Recoller la dernière dictée », may be set: its press is `paste-last`, and
// main delivers the last text again. Main may end a
// recording itself (no microphone, too long): a `flash`, or an `indicator`
// other than `recording`, for the id being recorded ends it on the helper's
// side, with no `stop` or `cancel` back. Lines naming another id than the
// latest dictation's are ignored, but `deliver`, which always delivers.

/** Longest label: a word or two the capsule says. In code points, as zod counts them. */
export const DICTATION_LABEL_MAX = 200;
/** Longest live text the capsule shows: main sends its end. */
export const DICTATION_LIVE_TEXT_MAX = 2000;
/** Longest text delivered: an hour of speech. */
export const DICTATION_TEXT_MAX = 100_000;
/** Longest line either way, newline excluded: a text of 100,000 code points, escaped. */
export const DICTATION_LINE_MAX = 1024 * 1024;
/** The virtual key codes Carbon knows (`kVK_*`). */
export const DICTATION_KEY_CODE_MAX = 255;

const DictationId = named(
  "DictationId",
  "One dictation, from its `start`; the helper makes it (a lowercase UUID).",
  Uuid.clone(),
);

const Label = named(
  "DictationLabel",
  "Text main translated, shown as is.",
  z.string().min(1).max(DICTATION_LABEL_MAX),
);

export const DICTATION_MODIFIERS = ["command", "option", "control", "shift"] as const;
export const DICTATION_MODES = ["hold-or-double-tap", "hold", "tap", "double-tap"] as const;
/** How many shortcuts may start a dictation at once. */
export const DICTATION_SHORTCUTS_MAX = 4;
/** How long ⎋ may have to be held to cancel a recording, in ms. */
export const DICTATION_ESCAPE_HOLD_MIN_MS = 200;
export const DICTATION_ESCAPE_HOLD_MAX_MS = 10_000;

export const DICTATION_SOLO_KEYS = [
  "fn",
  "left-option",
  "right-option",
  "right-command",
  "right-shift",
  "right-control",
] as const;

export const DictationChord = named(
  "DictationChord",
  "A key with its modifiers, taken as a Carbon hot key: no permission.",
  z.strictObject({
    kind: z.literal("chord"),
    /** The key's virtual key code, as pressed when the user recorded it (⌃⌥Space: 49). */
    keyCode: z.int().min(0).max(DICTATION_KEY_CODE_MAX),
    /** Each at most once; none for a function key alone (F13). */
    modifiers: z
      .array(z.enum(DICTATION_MODIFIERS))
      .max(DICTATION_MODIFIERS.length)
      .refine((modifiers) => new Set(modifiers).size === modifiers.length, "repeated modifier"),
  }),
);
export type DictationChord = z.output<typeof DictationChord>;

export const DictationShortcut = named(
  "DictationShortcut",
  "What the user holds: a chord (a Carbon hot key, no permission) or one modifier key alone (a listen-only tap on modifier changes, Input Monitoring).",
  z.discriminatedUnion("kind", [
    DictationChord,
    z.strictObject({
      kind: z.literal("key"),
      /** Fn (or 🌐), or a modifier on one side of the keyboard. */
      key: z.enum(DICTATION_SOLO_KEYS),
    }),
  ]),
);
export type DictationShortcut = z.output<typeof DictationShortcut>;

/** Which shortcuts to hold, how, and the words the helper says by itself. Sent at start and on every change. */
const ConfigCommand = z.strictObject({
  type: z.literal("config"),
  /**
   * Each starts the same dictation, one at a time: one to four, none twice.
   * The keys alone share one tap; a chosen key moving while another is held
   * spoils that press, as any other modifier does.
   */
  shortcuts: z
    .array(DictationShortcut)
    .min(1)
    .max(DICTATION_SHORTCUTS_MAX)
    .refine((shortcuts) => {
      const keys = shortcuts.map((shortcut) =>
        shortcut.kind === "key"
          ? shortcut.key
          : `${shortcut.keyCode}:${[...shortcut.modifiers].sort().join("+")}`,
      );
      return new Set(keys).size === keys.length;
    }, "repeated shortcut"),
  /**
   * `hold-or-double-tap`: held while speaking, a double tap locks hands-free
   * and a press ends it; `hold`: held while speaking, nothing locks; `tap`: a
   * press starts, the next ends; `double-tap`: a double tap starts, a press
   * ends, a single tap is nothing (a chord only: one key alone takes it as
   * `hold-or-double-tap`).
   */
  mode: z.enum(DICTATION_MODES),
  /** « Recoller la dernière dictée »: a second chord, pressed for `paste-last`; null for none. */
  pasteLast: DictationChord.nullable(),
  /** « Tink » at the start, « Pop » at the stop, « Funk » at a cancel. */
  sounds: z.boolean(),
  /**
   * How long ⎋ is held, while recording, to cancel. A shorter press goes on
   * to the app in front and cancels nothing; the capsule fills while it is held.
   */
  escapeHoldMs: z.int().min(DICTATION_ESCAPE_HOLD_MIN_MS).max(DICTATION_ESCAPE_HOLD_MAX_MS),
  /** What the capsule says after a delivery the helper made. */
  labels: z.strictObject({
    /** « Copié »: the text is on the clipboard. */
    copied: Label,
    /** « Champ protégé »: a password field was in front; nothing was pasted. */
    secureInput: Label,
    /** « Erreur »: the clipboard refused the text. */
    error: Label,
  }),
});

/** What the capsule shows for a dictation. */
const IndicatorCommand = z.strictObject({
  type: z.literal("indicator"),
  id: DictationId,
  /**
   * `recording` is taken only while the helper records `id`; `cleaning`: the
   * text is cleaned before the paste (ADR 064), `text` its word; `hidden`
   * lets the capsule go.
   */
  phase: z.enum(["recording", "transcribing", "cleaning", "hidden"]),
  /** The microphone's level, for the dot; null outside `recording`. */
  level: z.number().min(0).max(1).nullable(),
  /** The text written so far, or its end; the capsule shows the end of it on one line. */
  text: z.string().min(1).max(DICTATION_LIVE_TEXT_MAX).nullable(),
});

/** Said for 1.2 s, then the capsule goes. */
const FlashCommand = z.strictObject({
  type: z.literal("flash"),
  id: DictationId,
  /** « Rien entendu », « Aucun micro », « Erreur ». */
  label: Label,
  tone: z.enum(["info", "error"]),
});

/** The text to put at the cursor, or on the clipboard only. */
const DeliverCommand = z.strictObject({
  type: z.literal("deliver"),
  id: DictationId,
  text: z.string().min(1).max(DICTATION_TEXT_MAX),
  /** « Coller » or « Copier seulement ». */
  output: z.enum(["paste", "copy"]),
});

export const DICTATION_PERMISSIONS = ["accessibility", "post-events", "listen-events"] as const;

export const DictationCommand = named(
  "DictationCommand",
  "One line main sends sondine-dictation.",
  z.discriminatedUnion("type", [
    ConfigCommand,
    IndicatorCommand,
    FlashCommand,
    DeliverCommand,
    /** Answered by `permissions`. */
    z.strictObject({ type: z.literal("permissions.check") }),
    /** Shows macOS's prompt or opens its pane, then answers `permissions` as they are now. */
    z.strictObject({
      type: z.literal("permissions.request"),
      which: z.enum(DICTATION_PERMISSIONS),
    }),
  ]),
);
export type DictationCommand = z.output<typeof DictationCommand>;
export type DictationCommandType = DictationCommand["type"];
export const DICTATION_COMMAND_TYPES: readonly DictationCommandType[] =
  DictationCommand.options.map((option) => option.shape.type.value);

const Grant = z.enum(["granted", "denied"]);

export const DictationEvent = named(
  "DictationEvent",
  "One line sondine-dictation sends main.",
  z.discriminatedUnion("type", [
    /** Running, waiting for its `config`; `notch`: a screen has a notch. */
    z.strictObject({ type: z.literal("ready"), notch: z.boolean() }),
    /**
     * After each `config`, one per shortcut in its order: `ok` (listening for
     * it), `taken` (another app holds the chord), `refused` (Carbon or macOS
     * refused it), `needs-permission` (one key alone needs Input Monitoring).
     * A shortcut starts nothing but on `ok`. `pasteLast`: the same for the
     * « Recoller » chord (`taken` too when it is one of the dictation's
     * own); null when there is none.
     */
    z.strictObject({
      type: z.literal("shortcut"),
      statuses: z
        .array(z.enum(["ok", "taken", "refused", "needs-permission"]))
        .min(1)
        .max(DICTATION_SHORTCUTS_MAX),
      pasteLast: z.enum(["ok", "taken", "refused"]).nullable(),
    }),
    /**
     * A dictation begins: main starts the recording. `app`: the app in front
     * then, by bundle ID; null when none has one. A dictation is pasted with
     * the one before it only in the same app.
     */
    z.strictObject({ type: z.literal("start"), id: DictationId, app: BundleId.nullable() }),
    /** The « Recoller » chord was pressed: main delivers the last text again. */
    z.strictObject({ type: z.literal("paste-last") }),
    /**
     * The user is done speaking: main stops the recording and transcribes.
     * `spoiled`: another key or a click came with the one key alone; still a
     * stop (only ⎋ held cancels), but one in which nothing was heard ends
     * in silence.
     */
    z.strictObject({ type: z.literal("stop"), id: DictationId, spoiled: z.boolean() }),
    /** Nothing to transcribe: `short` (a press under 300 ms), `escape` (⎋ held `escapeHoldMs`). */
    z.strictObject({
      type: z.literal("cancel"),
      id: DictationId,
      reason: z.enum(["short", "escape"]),
    }),
    /**
     * How a `deliver` went: `pasted` (⌘V posted), `copied` (« Copier
     * seulement »), `not-allowed` (no Accessibility or post-event access: the
     * text stays on the clipboard), `secure-input` (a password field: nothing
     * pasted, nothing left on the clipboard), `failed` (the clipboard refused it).
     * `app`: the app in front then, by bundle ID; null when none has one.
     */
    z.strictObject({
      type: z.literal("delivered"),
      id: DictationId,
      outcome: z.enum(["pasted", "copied", "not-allowed", "secure-input", "failed"]),
      app: BundleId.nullable(),
    }),
    /** Answers `permissions.check` and `permissions.request`, and comes again when macOS changes one. */
    z.strictObject({
      type: z.literal("permissions"),
      accessibility: Grant,
      postEvents: Grant,
      listenEvents: Grant,
    }),
  ]),
);
export type DictationEvent = z.output<typeof DictationEvent>;
export type DictationEventType = DictationEvent["type"];
export const DICTATION_EVENT_TYPES: readonly DictationEventType[] = DictationEvent.options.map(
  (option) => option.shape.type.value,
);
