import {
  commitmentShown,
  voiceNumber,
  type JournalCommitment,
  type JournalState,
  type JournalVoice,
} from "@sondine/api";
import { addDays, dayOf } from "../../lib/day";
import { unconfirmed } from "../../lib/labels";
import { m } from "../../paraglide/messages.js";
import { getLocale } from "../../paraglide/runtime.js";

// How the journal reads (ADR 028): its voices named as the transcript names
// them now (« Marie », « Voix 2 », « Moi »), or, for a voice nobody named,
// whom Sondine takes it for, to confirm (« Marie ? », ADR 030); a
// commitment's people and date in a few words. A line's own words are the
// model's, or the user's.

/** A voice's name now: the person's, « Moi », or its number among the others. */
export function journalVoiceName(voice: JournalVoice, voices: readonly JournalVoice[]): string {
  if (voice.self) return m.voice_self();
  if (voice.name !== null) return voice.name;
  if (voice.ordinal === null) return m.voice_unknown();
  const self = voices.find((candidate) => candidate.self)?.ordinal ?? null;
  return m.voice_number({ number: String(voiceNumber(voice.ordinal, self)) });
}

/** A voice as it is read: Sondine's guess too, « Marie ? », « Marie* » once recognized (ADR 030). */
export function journalVoiceHeard(voice: JournalVoice, voices: readonly JournalVoice[]): string {
  const guess = voice.name === null && !voice.self ? voice.guess : null;
  if (guess === null) return journalVoiceName(voice, voices);
  const name = guess.person.self ? m.voice_self() : guess.person.name;
  return guess.recognized ? unconfirmed(name) : m.voice_guess({ name });
}

/**
 * The line with `{P2}` replaced by the voice's name (the user's names only:
 * what the user edits); an unknown ref stays as written.
 */
export function journalText(text: string, voices: readonly JournalVoice[]): string {
  return journalPieces(text, voices)
    .map((piece) => (typeof piece === "string" ? piece : journalVoiceName(piece, voices)))
    .join("");
}

/** The line to read and not edit, in a list or the calendar: a voice Sondine recognized is named too. */
export function journalReading(text: string, voices: readonly JournalVoice[]): string {
  return journalPieces(text, voices)
    .map((piece) =>
      typeof piece === "string"
        ? piece
        : piece.guess?.recognized === true
          ? journalVoiceHeard(piece, voices)
          : journalVoiceName(piece, voices),
    )
    .join("");
}

/** A line's words, with its voices where `{P2}` stood, to show each as it should read. */
export type JournalPiece = string | JournalVoice;

export function journalPieces(text: string, voices: readonly JournalVoice[]): JournalPiece[] {
  const pieces: JournalPiece[] = [];
  let from = 0;
  for (const match of text.matchAll(/\{(P\d+)\}/g)) {
    const voice = voices.find((candidate) => candidate.ref === match[1]);
    if (voice === undefined) continue;
    if (match.index > from) pieces.push(text.slice(from, match.index));
    pieces.push(voice);
    from = match.index + match[0].length;
  }
  if (from < text.length) pieces.push(text.slice(from));
  return pieces;
}

const capitalized = (text: string) => text.charAt(0).toLocaleUpperCase(getLocale()) + text.slice(1);

/**
 * The words a commitment reads as: the user's own, else its brief's once
 * written (the action with what it is about, ADR 028), else the journal's.
 */
export function commitmentWords(commitment: JournalCommitment): string {
  return commitmentShown(commitment).text;
}

/** The sentences a commitment's words rest on: its brief's when they are shown, else its own. */
export function commitmentCitations(commitment: JournalCommitment) {
  return commitmentShown(commitment).citations;
}

/** A commitment's text, starting with a capital as a line does. */
export function commitmentText(commitment: JournalCommitment): string {
  return capitalized(journalText(commitmentWords(commitment), commitment.voices));
}

/** A commitment's text in pieces, starting with a capital as a line does. */
export function commitmentPieces(commitment: JournalCommitment): JournalPiece[] {
  const [first, ...rest] = journalPieces(commitmentWords(commitment), commitment.voices);
  return typeof first === "string"
    ? [capitalized(first), ...rest]
    : first === undefined
      ? []
      : [first, ...rest];
}

/** A translated sentence with voices put where its placeholders were. */
function withVoices(template: string, voices: readonly JournalVoice[]): JournalPiece[] {
  const pieces: JournalPiece[] = [];
  template.split(/(⟦\d⟧)/).forEach((part) => {
    const index = /^⟦(\d)⟧$/.exec(part)?.[1];
    const voice = index === undefined ? undefined : voices[Number(index)];
    if (voice !== undefined) pieces.push(voice);
    else if (part !== "") pieces.push(part);
  });
  return pieces;
}

/**
 * Who promised it to whom, when it is not the user's own promise to no one:
 * « à Marie », « Marie », « Marie → moi ».
 */
export function commitmentPeople(commitment: JournalCommitment): JournalPiece[] | null {
  const { who, to } = commitment;
  const [a, b] = ["⟦0⟧", "⟦1⟧"];
  if (who === null || who.self) {
    return to === null ? null : withVoices(m.journal_to({ name: a }), [to]);
  }
  return to?.self === true
    ? withVoices(m.journal_from_to_me({ name: a }), [who])
    : to === null
      ? [who]
      : withVoices(m.journal_from_to({ from: a, to: b }), [who, to]);
}

export type DueTone = "past" | "soon" | "later";

/** « aujourd'hui », « demain », « jeudi 12 nov. », and whether it is past. */
export function dueLabel(due: string, today: string): { text: string; tone: DueTone } {
  if (due === today) return { text: m.journal_due_today(), tone: "soon" };
  if (due === addDays(today, 1)) return { text: m.journal_due_tomorrow(), tone: "soon" };
  const [year = 1970, month = 1, day = 1] = due.split("-").map(Number);
  const date = new Date(year, month - 1, day, 12);
  const text = new Intl.DateTimeFormat(getLocale(), {
    weekday: "long",
    day: "numeric",
    month: "short",
    ...(due.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
  }).format(date);
  return { text, tone: due < today ? "past" : "later" };
}

/**
 * Days an open commitment stays on today's list without a date close by
 * (Téo, 2026-11-10): older ones, or late by more, fold under « plus anciens ».
 */
export const RECENT_COMMITMENT_DAYS = 7;

/** The user's voice: named as them, or taken for them, recognized or to confirm (ADR 030). */
const isUser = (voice: JournalVoice | null) =>
  voice !== null && (voice.self || (voice.name === null && voice.guess?.person.self === true));

export interface CommitmentGroups {
  /** What the user promised and what was promised to them, of the last week. */
  readonly mine: JournalCommitment[];
  /** Theirs, made more than a week ago without a date, or late by more than a week. */
  readonly older: JournalCommitment[];
  /** Between other people. */
  readonly others: JournalCommitment[];
}

/**
 * Today's open commitments in three groups (Téo, 2026-11-10). A line the
 * user corrected, or their word standing alone, is theirs.
 */
export function commitmentGroups(
  commitments: readonly JournalCommitment[],
  today: string,
): CommitmentGroups {
  const cutoff = addDays(today, -RECENT_COMMITMENT_DAYS);
  const groups: CommitmentGroups = { mine: [], older: [], others: [] };
  for (const commitment of commitments) {
    const users =
      commitment.itemId === null ||
      commitment.edited ||
      isUser(commitment.who) ||
      isUser(commitment.to);
    if (!users) groups.others.push(commitment);
    else if ((commitment.due ?? dayOf(commitment.startMs)) < cutoff) groups.older.push(commitment);
    else groups.mine.push(commitment);
  }
  return groups;
}

export interface CommitmentBoard {
  /** The user's, due before today. */
  readonly late: JournalCommitment[];
  /** The user's, due today or in the next 7 days. */
  readonly soon: JournalCommitment[];
  /** The user's, due after that. */
  readonly later: JournalCommitment[];
  /** The user's, without a date, newest first. */
  readonly undated: JournalCommitment[];
  /** Between other people. */
  readonly others: JournalCommitment[];
}

/**
 * Open commitments of every day by when they are due (the Commitments page,
 * Téo, 2026-11-19): late, the next 7 days and later sooner first, undated
 * newest first; others' apart, as on Today.
 */
export function commitmentBoard(
  commitments: readonly JournalCommitment[],
  today: string,
): CommitmentBoard {
  const week = addDays(today, RECENT_COMMITMENT_DAYS);
  const board: CommitmentBoard = { late: [], soon: [], later: [], undated: [], others: [] };
  for (const commitment of commitments) {
    const users =
      commitment.itemId === null ||
      commitment.edited ||
      isUser(commitment.who) ||
      isUser(commitment.to);
    if (!users) board.others.push(commitment);
    else if (commitment.due === null) board.undated.push(commitment);
    else if (commitment.due < today) board.late.push(commitment);
    else if (commitment.due <= week) board.soon.push(commitment);
    else board.later.push(commitment);
  }
  const byDue = (a: JournalCommitment, b: JournalCommitment) =>
    (a.due ?? "").localeCompare(b.due ?? "") || a.startMs - b.startMs;
  return {
    late: board.late.toSorted(byDue),
    soon: board.soon.toSorted(byDue),
    later: board.later.toSorted(byDue),
    undated: board.undated.toSorted((a, b) => b.startMs - a.startMs),
    others: board.others,
  };
}

/** The people a commitment names, the user left out: who committed and to whom. */
export function commitmentNames(commitment: JournalCommitment): string[] {
  return [commitment.who, commitment.to].flatMap((voice) =>
    voice === null || voice.self || voice.name === null ? [] : [voice.name],
  );
}

/** The user among the people a commitment names, in the Commitments filter. */
export const SELF_KEY = "@self";

/**
 * Whom a commitment names, as the Commitments filter knows them: their
 * names, and `SELF_KEY` when the user is one of them (Téo, 2026-12-02).
 */
export function commitmentKeys(commitment: JournalCommitment): string[] {
  return [
    ...(isUser(commitment.who) || isUser(commitment.to) ? [SELF_KEY] : []),
    ...commitmentNames(commitment),
  ];
}

/** Kept when it names any of the people chosen; every one when none is. */
export function namesAny(commitment: JournalCommitment, chosen: readonly string[]): boolean {
  if (chosen.length === 0) return true;
  const people = commitmentKeys(commitment);
  return chosen.some((key) => people.includes(key));
}

export interface CommitmentSides {
  /** What the user has to do: theirs, or the user's own line with no one else to do it. */
  readonly owe: JournalCommitment[];
  /** What is owed to the user: someone else's, made to them. */
  readonly owed: JournalCommitment[];
  /** Between other people. */
  readonly others: JournalCommitment[];
}

/**
 * The Commitments page in two columns (Téo, 2026-12-02): what the user has to
 * do, and what others promised them; between others apart.
 */
export function commitmentSides(commitments: readonly JournalCommitment[]): CommitmentSides {
  const sides: CommitmentSides = { owe: [], owed: [], others: [] };
  for (const commitment of commitments) {
    const users =
      commitment.itemId === null ||
      commitment.edited ||
      isUser(commitment.who) ||
      isUser(commitment.to);
    if (!users) sides.others.push(commitment);
    else if (!isUser(commitment.who) && commitment.who !== null && isUser(commitment.to)) {
      sides.owed.push(commitment);
    } else sides.owe.push(commitment);
  }
  return sides;
}

/**
 * The journal has something on its way: asked for, or being written. A view
 * waiting for its lines asks again until they come (a request returns at
 * once, before the writing ends).
 */
export function journalBusy(state: {
  readonly requested: boolean;
  readonly writing: boolean;
}): boolean {
  return state.requested || state.writing;
}

/** Today's point (ADR 028): what to do, what others owe, whom things are open with. */
export interface ThePoint {
  /** The user's own: late first, then by date, then the undated, newest first. */
  readonly todo: JournalCommitment[];
  /** What others promised the user, the longest waited first. */
  readonly waiting: JournalCommitment[];
  /** People the open ones name, most first, at most four. */
  readonly people: [string, number][];
}

export function thePoint(commitments: readonly JournalCommitment[], today: string): ThePoint {
  const sides = commitmentSides(commitments);
  const board = commitmentBoard(sides.owe, today);
  const counts = new Map<string, number>();
  for (const commitment of commitments) {
    for (const name of new Set(commitmentNames(commitment))) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return {
    todo: [...board.late, ...board.soon, ...board.later, ...board.undated],
    waiting: sides.owed.toSorted((a, b) => a.startMs - b.startMs),
    people: [...counts.entries()]
      .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], getLocale()))
      .slice(0, 4),
  };
}

/** Whole days from the day `ms` falls on to `today`, in the Mac's time zone. */
export function daysWaited(ms: number, today: string): number {
  return Math.max(0, Math.round((noonOf(today) - noonOf(dayOf(ms))) / 86_400_000));
}

const noonOf = (day: string) => {
  const [year = 1970, month = 1, date = 1] = day.split("-").map(Number);
  return new Date(year, month - 1, date, 12).getTime();
};

/** The providers' names, as Settings ▸ IA shows them. */
const PROVIDER_NAMES: Record<JournalState["provider"], string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
};

/** The word when the journal's provider did not answer: the one that writes it, named. */
export function journalPausedLine(provider: JournalState["provider"]): string {
  return m.journal_claude_paused({ provider: PROVIDER_NAMES[provider] });
}
