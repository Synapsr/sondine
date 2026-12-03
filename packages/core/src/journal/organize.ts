import { selfAsPronoun } from "./self-pronoun";
// The agent that speaks first (ADR 027, amended 2026-12-03): « Votre
// journée », worked out on the Mac from the open commitments, with no model.
// Core decides with it whether a note is worth posting; the window lays out
// its cards with it, from the commitments as they are when it is read, so a
// note keeps no text and no id of its own.

/** What these rules read of a commitment (`JournalCommitment` has more). */
export interface OrganizedCommitment {
  readonly status: "open" | "done" | "dismissed";
  /** `YYYY-MM-DD`; null when none was said. */
  readonly due: string | null;
  /** When it was said. */
  readonly startMs: number;
  readonly who: { readonly self: boolean } | null;
  readonly to: { readonly self: boolean } | null;
}

/** Someone owes the user something for this long before the note brings it up. */
export const WAITING_DAYS = 7;
/** Nothing older is brought up: what has waited a month is no news. */
export const ORGANIZE_DAYS = 30;
/** The note's hour, local: the first look at or after it posts the day's note. */
export const NOTE_HOUR = 7;

const DAY_MS = 86_400_000;

export interface Organized<T> {
  /** The user's, due today. */
  readonly today: readonly T[];
  /** The user's, due before today, oldest date first. */
  readonly overdue: readonly T[];
  /** Owed to the user for `WAITING_DAYS` or more, with no date still ahead, oldest first. */
  readonly waiting: readonly T[];
}

/** `day` minus `days` days, as `YYYY-MM-DD`. */
export function dayBefore(day: string, days: number): string {
  return new Date(utcOf(day) - days * DAY_MS).toISOString().slice(0, 10);
}

/** A calendar day's midnight, in UTC: days apart count without time zones. */
function utcOf(day: string): number {
  const [year = 1970, month = 1, date = 1] = day.split("-").map((part) => Number(part));
  return Date.UTC(year, month - 1, date);
}

/** The open commitments the note speaks of, as of `today` (local) and `nowMs`. */
export function organize<T extends OrganizedCommitment>(
  commitments: readonly T[],
  today: string,
  nowMs: number,
): Organized<T> {
  const oldest = nowMs - ORGANIZE_DAYS * DAY_MS;
  const oldestDue = dayBefore(today, ORGANIZE_DAYS);
  const open = commitments.filter((c) => c.status === "open" && c.startMs >= oldest);
  const mine = open.filter((c) => c.who?.self === true);
  const owed = open.filter((c) => c.to?.self === true && c.who?.self !== true);
  return {
    today: mine.filter((c) => c.due === today).toSorted((a, b) => a.startMs - b.startMs),
    overdue: mine
      .filter((c) => c.due !== null && c.due < today && c.due >= oldestDue)
      .toSorted((a, b) => (a.due ?? "").localeCompare(b.due ?? "") || a.startMs - b.startMs),
    waiting: owed
      .filter(
        (c) => c.startMs <= nowMs - WAITING_DAYS * DAY_MS && (c.due === null || c.due < today),
      )
      .toSorted((a, b) => a.startMs - b.startMs),
  };
}

/** The note posted last: its day and when. */
export interface LastNote {
  readonly day: string;
  readonly atMs: number;
}

/**
 * Whether something is new since the last note: a commitment in one of the
 * lists now that was not in that list when the last note was posted (its
 * day and time), whatever made it enter: a date that is today, a date passed,
 * a wait that crossed `WAITING_DAYS`, or a date ahead that passed for
 * something already owed. What the last note already said is not said
 * again, so the same late commitment does not come back every morning.
 */
export function hasNews<T extends OrganizedCommitment>(
  commitments: readonly T[],
  today: string,
  nowMs: number,
  last: LastNote | null,
): boolean {
  const now = organize(commitments, today, nowMs);
  if (last === null) return now.today.length + now.overdue.length + now.waiting.length > 0;
  const before = organize(commitments, last.day, last.atMs);
  return LISTS.some((list) => {
    const said = new Set<T>(before[list]);
    return now[list].some((commitment) => !said.has(commitment));
  });
}

const LISTS = ["today", "overdue", "waiting"] as const;

/** Days since a commitment was said, counted on local calendar days. */
export function daysWaiting(startDay: string, today: string): number {
  return Math.max(0, Math.round((utcOf(today) - utcOf(startDay)) / DAY_MS));
}

export type DraftLanguage = "fr" | "en";

export interface DraftVoice {
  readonly ref: string;
  readonly name: string | null;
  readonly self: boolean;
}

/**
 * A follow-up to copy for something owed to the user: « Bonjour Paul, tu as
 * pu envoyer les photos du chantier ? ». Built from the commitment's action,
 * an infinitive as the journal writes it, and the name the user gave the
 * voice; without one, no name. French says « tu »: whether the user says
 * « tu » or « vous » to the person is not known, and no neutral question
 * reads naturally (ADR 027, 2026-12-03); the user edits it before sending.
 * A reflexive verb takes the second person (« s'occuper » gives « t'occuper »),
 * the user's « me » stays (« me tenir au courant »), and a voice the
 * action names reads by its name (« parler d'Alice »), or « … » to fill in.
 * A line that is not an action (a French line not in the infinitive, an
 * English one with a subject, any line that opens on a person) gets no
 * draft (null): the card offers « Fait » alone.
 */
export function followUpDraft(
  action: string,
  voices: readonly DraftVoice[],
  whoRef: string | null,
  language: DraftLanguage,
): string | null {
  const who = voices.find((voice) => voice.ref === whoRef) ?? null;
  const name = who === null || who.self ? null : who.name;
  // The user as the journal writes them (« M'envoyer le devis », ADR 028), then the others by name.
  const selfRef = voices.find((voice) => voice.self)?.ref ?? null;
  const named = withVoices(selfAsPronoun(action, selfRef, language), voices, language);
  const trimmed = named
    .trim()
    // « … » stays: it is where a voice without a name goes.
    .replace(/[.!?]+$/u, "")
    .trim();
  // A line that opens on a person (« Paul will send », « {P2} envoie ») is a sentence, not an action.
  const opening = /^\S+/u.exec(trimmed)?.[0] ?? "";
  if (/^\{P\d+\}/u.test(action.trim()) || voices.some((voice) => voice.name === opening)) {
    return null;
  }
  const lowered = lowerFirst(trimmed);
  if (language === "en") {
    if (!startsWithEnglishAction(lowered)) return null;
    return `${name === null ? "Hi" : `Hi ${name}`}, did you get a chance to ${lowered}?`;
  }
  // Not an action in the infinitive (« Camille fait les fiches »): no follow-up rather than a stiff one.
  if (!startsWithInfinitive(lowered)) return null;
  // « tu as pu envoyer le devis à moi ? »: where `selfAsPronoun` keeps « à moi », nobody would say it.
  if (/(?:^|\s)à\s+moi(?=[\s,.;:!?)]|$)/iu.test(lowered)) return null;
  return `${name === null ? "Bonjour" : `Bonjour ${name}`}, tu as pu ${secondPerson(lowered)} ?`;
}

/**
 * `{P3}` by the voice's name, « … » without one (the user is already a
 * pronoun, `selfAsPronoun`); in French, « de », « que », « le » and « la » elide before a name
 * that starts with a vowel (« parler d'Alice », « dire qu'Émile »).
 */
function withVoices(
  action: string,
  voices: readonly DraftVoice[],
  language: DraftLanguage,
): string {
  return action.replace(
    /(?:(^|[\s(])(de|que|le|la)\s+)?\{(P\d+)\}/giu,
    (_whole, space: string | undefined, word: string | undefined, ref: string) => {
      const voice = voices.find((candidate) => candidate.ref === ref);
      const said = voice?.name ?? "…";
      if (word === undefined) return said;
      const elides = language === "fr" && said !== "…" && VOWEL.test(said);
      return `${space ?? ""}${elides ? `${word.slice(0, -1)}'` : `${word} `}${said}`;
    },
  );
}

/** A name that takes « d' » or « qu' » (« Alice », « Émile »). */
const VOWEL = /^[aeiouyàâäéèêëîïôöùûüœæ]/iu;

/** English words that make a line a sentence about someone rather than an action. */
const ENGLISH_SUBJECTS = /^(?:i|you|he|she|it|we|they|someone|everyone|nobody)$/iu;
const ENGLISH_AUXILIARIES =
  /^(?:will|would|shall|should|can|could|may|might|must|is|are|was|were|has|have|had|does|did|'s|'ll|'d)$/iu;

/** « send the invoice », not « she is sending » nor « Paul will send ». */
function startsWithEnglishAction(text: string): boolean {
  const [first = "", second = ""] = text.split(/\s+/u);
  if (first === "" || ENGLISH_SUBJECTS.test(first) || ENGLISH_AUXILIARIES.test(second)) {
    return false;
  }
  return !/['’]s$/u.test(first);
}

/** « envoyer… », « me tenir… », « s'occuper… », « le rendre… »: an action as the journal writes it. */
function startsWithInfinitive(text: string): boolean {
  const words = text.split(/\s+/u);
  const [first = "", second = ""] = words;
  const elided = /^[mtsl]['’]([\p{L}-]+)$/iu.exec(first)?.[1];
  if (elided !== undefined) return INFINITIVE.test(elided);
  if (/^(?:me|te|se|le|la|les|lui|leur|y|en)$/iu.test(first)) return INFINITIVE.test(second);
  return INFINITIVE.test(first);
}

/** A sentence's first letter in lower case, unless the word is all capitals (« PDF »). */
function lowerFirst(text: string): string {
  const first = /^\S+/u.exec(text)?.[0] ?? "";
  if (first.length > 1 && first === first.toLocaleUpperCase("fr")) return text;
  return text.charAt(0).toLocaleLowerCase("fr") + text.slice(1);
}

/** An infinitive, as the journal writes an action (« occuper », « renseigner »). */
const INFINITIVE = /^[\p{L}-]+(?:er|ir|re|oir)\b/u;

/**
 * « se » and « s' » before an infinitive take the second person: « s'occuper
 * de la salle » reads « t'occuper de la salle », « aller se renseigner »
 * « aller te renseigner ». « s'il » (« si il ») is left alone.
 */
function secondPerson(text: string): string {
  return text.replace(
    /(^|\s)(?:se\s+([\p{L}-]+)|s['’]([\p{L}-]+))/gu,
    (whole, space: string, full?: string, elided?: string) => {
      if (full !== undefined) return INFINITIVE.test(full) ? `${space}te ${full}` : whole;
      if (elided === undefined || /^ils?$/iu.test(elided) || !INFINITIVE.test(elided)) {
        return whole;
      }
      return `${space}t'${elided}`;
    },
  );
}
