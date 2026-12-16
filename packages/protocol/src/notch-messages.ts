import * as z from "zod";
import { named } from "./registry";

// The island beside the notch (ADR 025, ADR 036, ADR 053): main starts
// `sondine-notch` while a call goes on, or for a card (a call that ended, a
// forgotten pause), and tells it what to show: the call with its switch, whom
// it may be with, or the card. The helper says what the user clicked, what
// was dropped on it or pasted there (ADR 053), and when a card has had its
// time. Every word comes from main, translated, and the app's icon too; the
// helper has no strings of its own and reads no file: a drop gives main the
// files' paths, and core reads them as for a drop on the window (ADR 024).
//
//   main → helper   NotchCommand, one per line; closing stdin hides the notch
//                   and the helper exits
//   helper → main   NotchEvent, one per line
//
// Each `show` carries a view number; a click names the view it was made on,
// so main ignores a click on a view it has since replaced. Each drop or ⌘V
// carries a number the helper gives it, which main's `flash` names again: an
// answer crossing a newer gesture on the pipes is not taken for its answer.

/**
 * Longest label: a name with « ? », a menu item. Lengths on this wire are in
 * code points, as zod counts them.
 */
export const NOTCH_LABEL_MAX = 200;
/** Most people a call suggests. */
export const NOTCH_PEOPLE_MAX = 4;
/** Longest initial: one character a person reads, which an emoji may spell in several. */
export const NOTCH_MONOGRAM_MAX = 16;
/** Longest icon: a small PNG, in base64. */
export const NOTCH_ICON_MAX = 24 * 1024;
/** Most buttons a card has. */
export const NOTCH_CARD_ACTIONS_MAX = 2;
/** Longest line either way, newline excluded. */
export const NOTCH_LINE_MAX = 64 * 1024;
/** Most files one drop gives (ADR 024: 20 per gesture); the rest are counted. */
export const NOTCH_DROP_FILES_MAX = 20;
/** Longest path of a dropped file (macOS's `PATH_MAX`), in code points. */
export const NOTCH_DROP_PATH_MAX = 1024;
/** Longest link dropped (a page dragged from a browser). */
export const NOTCH_DROP_LINK_MAX = 4096;

const RowId = named(
  "RowId",
  "A row id in Sondine's database.",
  z.int().min(1).max(Number.MAX_SAFE_INTEGER),
);

const RequestNumber = named(
  "NotchRequest",
  "Which drop or ⌘V a `flash` answers; the helper counts them from 1.",
  z.int().min(1).max(Number.MAX_SAFE_INTEGER),
);

const ViewNumber = named(
  "ViewNumber",
  "Which `show` a click was made on; main counts them from 1.",
  z.int().min(1).max(Number.MAX_SAFE_INTEGER),
);

const Label = named(
  "NotchLabel",
  "Text main translated, shown as is.",
  z.string().min(1).max(NOTCH_LABEL_MAX),
);

const NotchPerson = named(
  "NotchPerson",
  "A person the call may be with; a click opens her page in the app.",
  z.strictObject({
    personId: RowId,
    /** « Marie ? »: always a guess. */
    label: Label,
    /** Her initial, beside the notch. */
    monogram: z.string().min(1).max(NOTCH_MONOGRAM_MAX),
  }),
);

const CallKey = named(
  "CallKey",
  "The call or the card shown; the same one keeps its key.",
  z.string().min(1).max(64),
);

/** The app's icon, a PNG in base64; null shows its initial. */
const Icon = z.base64().min(1).max(NOTCH_ICON_MAX).nullable();
const Monogram = z.string().min(1).max(NOTCH_MONOGRAM_MAX);

const NotchAnnotation = named(
  "NotchAnnotation",
  "The call's annotation, while one films or waits paused (ADR 065): Hex's capsule controls, in the island.",
  z.strictObject({
    state: z.enum(["filming", "paused"]),
    /** When it began, in ms since the epoch: the island counts the time from it. */
    since: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
    /** The pen is on: clicks go to the ink. */
    pen: z.boolean(),
    /** « Annotation », said with the time for VoiceOver. */
    title: Label,
    /** « En pause ». */
    pause: Label,
    /** « Crayon », the pen's button for VoiceOver. */
    penLabel: Label,
    /** « Supprimer l’annotation », ✕ for VoiceOver. */
    discard: Label,
    /** « Supprimer ? », what ✕ becomes for a moment; a second click throws the annotation away. */
    confirm: Label,
  }),
);

const NotchCall = named(
  "NotchCall",
  "The call going on, with its switch.",
  z.strictObject({
    callId: CallKey,
    /** « Appel Discord ». */
    title: Label,
    /** « Sondine écoute », « En pause ». */
    detail: Label,
    icon: Icon,
    monogram: Monogram,
    /** Sondine may be recording it. */
    on: z.boolean(),
    /** What the switch is, for VoiceOver: « Écouter cet appel ». */
    toggle: Label,
    /** It has just started: the island says it, with the switch. */
    announce: z.boolean(),
    /** The recording going on, and what may be done with it. */
    episode: z.strictObject({ episodeId: RowId, open: Label, end: Label }).nullable(),
    /** « Ne plus prévenir ». */
    mute: Label,
    /** « Prévenez votre interlocuteur », while Sondine may record the call; null otherwise. */
    consent: Label.nullable(),
    /** The annotation filming or paused, over the call; null otherwise. */
    annotation: NotchAnnotation.nullable(),
  }),
);

const NotchCardAction = named(
  "NotchCardAction",
  "A button of a card.",
  z.strictObject({
    action: z.enum(["open-episode", "end-episode", "resume"]),
    label: Label,
    /** The recording it is for; null for `resume`. */
    episodeId: RowId.nullable(),
  }),
);

const NotchCard = named(
  "NotchCard",
  "Something said once: a call that ended, a forgotten pause.",
  z.strictObject({
    key: CallKey,
    title: Label,
    detail: Label,
    icon: Icon,
    monogram: Monogram.nullable(),
    actions: z.array(NotchCardAction).max(NOTCH_CARD_ACTIONS_MAX),
  }),
);

const NotchContext = named(
  "NotchContext",
  "Files dropped on the island, or ⌘V while the pointer rests on it, go to the call's conversation (ADR 053).",
  z.strictObject({
    /** « Déposez des fichiers ou ⌘V ». */
    hint: Label,
    /** « Relâchez pour ajouter à la conversation », while a file is dragged over it. */
    release: Label,
    /** « Ajout à la conversation… », until main says how it went. */
    adding: Label,
  }),
);

/** What the notch shows; it replaces the previous `show`. A card shows alone. */
const ShowCommand = z.strictObject({
  type: z.literal("show"),
  view: ViewNumber,
  call: NotchCall.nullable(),
  /** Whom the call may be with; the first one is named beside the notch. */
  people: z.array(NotchPerson).max(NOTCH_PEOPLE_MAX),
  /** « Masquer pour cet appel »: hides the people; null without any. */
  dismiss: z.strictObject({ label: Label, callId: RowId }).nullable(),
  card: NotchCard.nullable(),
  /** Resting the pointer on it opens it; otherwise a click does, and the pointer peeks. */
  openOnHover: z.boolean(),
  /** It takes files and ⌘V for the call's conversation; null when nothing would take them. */
  context: NotchContext.nullable(),
});

/** How a drop or a ⌘V went, said a moment in the island. */
const FlashCommand = z.strictObject({
  type: z.literal("flash"),
  /** The drop or ⌘V it answers, as the helper numbered it. */
  request: RequestNumber,
  /** « Ajouté à la conversation », « Presse-papiers vide »… */
  text: Label,
  /** Something was added. */
  ok: z.boolean(),
});

export const NotchCommand = named(
  "NotchCommand",
  "One line main sends sondine-notch.",
  z.discriminatedUnion("type", [ShowCommand, FlashCommand]),
);
export type NotchCommand = z.output<typeof NotchCommand>;
export type NotchCommandType = NotchCommand["type"];
export const NOTCH_COMMAND_TYPES: readonly NotchCommandType[] = NotchCommand.options.map(
  (option) => option.shape.type.value,
);

export const NotchEvent = named(
  "NotchEvent",
  "One line sondine-notch sends main.",
  z.discriminatedUnion("type", [
    /** Shown beside the notch of a screen. */
    z.strictObject({ type: z.literal("ready") }),
    /** No screen has a notch (now, or any more): the helper exits. */
    z.strictObject({ type: z.literal("no-notch") }),
    z.strictObject({ type: z.literal("open-person"), view: ViewNumber, personId: RowId }),
    z.strictObject({ type: z.literal("open-episode"), view: ViewNumber, episodeId: RowId }),
    z.strictObject({ type: z.literal("dismiss"), view: ViewNumber, callId: RowId }),
    /** The call's switch: what it asks for. */
    z.strictObject({
      type: z.literal("toggle"),
      view: ViewNumber,
      callId: CallKey,
      on: z.boolean(),
    }),
    z.strictObject({ type: z.literal("mute"), view: ViewNumber, callId: CallKey }),
    z.strictObject({ type: z.literal("end-episode"), view: ViewNumber, episodeId: RowId }),
    z.strictObject({ type: z.literal("resume"), view: ViewNumber }),
    /** The annotation's pen: what it asks for. */
    z.strictObject({ type: z.literal("annotation-pen"), view: ViewNumber, on: z.boolean() }),
    /** « Supprimer ? » clicked: the annotation is thrown away. */
    z.strictObject({ type: z.literal("annotation-discard"), view: ViewNumber }),
    /** The card has had its time, or was answered. */
    z.strictObject({ type: z.literal("done"), view: ViewNumber, key: CallKey }),
    /**
     * Dropped on the island: files (by their paths, at most 20; `more` counts
     * the others) or a link dragged from a browser.
     */
    z.strictObject({
      type: z.literal("drop"),
      view: ViewNumber,
      request: RequestNumber,
      paths: z
        .array(z.string().min(2).max(NOTCH_DROP_PATH_MAX).startsWith("/"))
        .max(NOTCH_DROP_FILES_MAX),
      link: z
        .string()
        .max(NOTCH_DROP_LINK_MAX)
        .regex(/^https?:\/\/\S+$/iu)
        .nullable(),
      more: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
    }),
    /** ⌘V while the pointer rests on the island: main reads the clipboard. */
    z.strictObject({ type: z.literal("paste"), view: ViewNumber, request: RequestNumber }),
  ]),
);
export type NotchEvent = z.output<typeof NotchEvent>;
export type NotchEventType = NotchEvent["type"];
export const NOTCH_EVENT_TYPES: readonly NotchEventType[] = NotchEvent.options.map(
  (option) => option.shape.type.value,
);
