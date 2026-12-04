import { selfAsPronoun } from "./self-pronoun";
import {
  COMMITMENT_KINDS,
  MAX_TEXT_CHARS,
  MAX_WHAT_CHARS,
  type CommitmentKind,
  type JournalRequest,
} from "./journal-prompt";

// What a model's answer may become (ADR 028): every item cites lines of its
// request, all of them real; voices are opaque ids (`{P2}`) the window
// resolves to names when it shows them. Anything else is dropped, never
// repaired into a claim the model did not make.

export interface JournalEventDraft {
  readonly kind: "event";
  /** With voices as `{P1}`, `{P2}`. */
  readonly text: string;
  readonly segmentIds: readonly number[];
}

export interface JournalCommitmentDraft {
  readonly kind: "commitment";
  /** The action, with voices as `{P2}` if any. */
  readonly text: string;
  /** Voice refs (`P1`), null when not said. */
  readonly who: string | null;
  readonly to: string | null;
  /** `YYYY-MM-DD`. */
  readonly due: string | null;
  readonly dueText: string | null;
  readonly segmentIds: readonly number[];
}

export type JournalDraft = JournalEventDraft | JournalCommitmentDraft;

/**
 * What a voice says it already did (`done`, set aside as not a commitment):
 * kept apart, to ask whether it keeps an open commitment of another
 * conversation (ADR 028, « Fait ? »). Never a commitment, never a line.
 */
export interface JournalDoneDraft {
  readonly kind: "done";
  /** What was done, voices as `{P2}`. */
  readonly text: string;
  readonly who: string | null;
  readonly to: string | null;
  readonly segmentIds: readonly number[];
}

/** An entry the model set aside as not a commitment, by its kind. */
export type SetAsideKind = Exclude<CommitmentKind, "promise" | "accepted">;

export type DropReason =
  | "empty"
  | "too-long"
  | "bad-cite"
  | "context-only"
  | "bad-voice"
  | "duplicate"
  | "vague";

export type JournalAnswer =
  | {
      readonly ok: true;
      readonly items: readonly JournalDraft[];
      /** What voices say they already did. */
      readonly done: readonly JournalDoneDraft[];
      readonly dropped: Readonly<Partial<Record<DropReason, number>>>;
      /** Entries the model itself sorted out of the commitments, by kind. */
      readonly setAside: Readonly<Partial<Record<SetAsideKind, number>>>;
    }
  | { readonly ok: false; readonly error: "not-json" | "bad-shape" };

interface AnswerShape {
  readonly journal: readonly { readonly text: string; readonly cite: readonly number[] }[];
  readonly commitments: readonly {
    readonly kind: CommitmentKind;
    readonly who: string | null;
    readonly to: string | null;
    readonly what: string;
    readonly due: string | null;
    readonly dueText: string | null;
    readonly cite: readonly number[];
  }[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const stringOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === "string";
const numbers = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every((n) => typeof n === "number");

/** The answer's shape, members beyond it ignored; null when it is not that. */
function shapeOf(json: unknown): AnswerShape | null {
  if (!isRecord(json) || !Array.isArray(json["journal"]) || !Array.isArray(json["commitments"])) {
    return null;
  }
  const journal: AnswerShape["journal"][number][] = [];
  for (const item of json["journal"]) {
    if (!isRecord(item) || typeof item["text"] !== "string" || !numbers(item["cite"])) return null;
    journal.push({ text: item["text"], cite: item["cite"] });
  }
  const commitments: AnswerShape["commitments"][number][] = [];
  for (const item of json["commitments"]) {
    const kind = isRecord(item)
      ? COMMITMENT_KINDS.find((candidate) => candidate === item["kind"])
      : undefined;
    if (
      !isRecord(item) ||
      kind === undefined ||
      typeof item["what"] !== "string" ||
      !numbers(item["cite"]) ||
      !stringOrNull(item["who"]) ||
      !stringOrNull(item["to"]) ||
      !stringOrNull(item["due"]) ||
      !stringOrNull(item["dueText"])
    ) {
      return null;
    }
    commitments.push({
      kind,
      who: item["who"],
      to: item["to"],
      what: item["what"],
      due: item["due"],
      dueText: item["dueText"],
      cite: item["cite"],
    });
  }
  return { journal, commitments };
}

const PLACEHOLDER = /\{([^{}]*)\}/g;
const BARE_REF = /(?<![{\w])P(\d{1,2})(?![}\w])/g;

/** The text with every voice as a known `{Pn}`, or null when it names one we do not know. */
function voicesIn(text: string, refs: ReadonlyMap<string, string>): string | null {
  // A model that wrote "P2" without braces meant the voice.
  const braced = text.replace(BARE_REF, (match, n: string) =>
    refs.has(`P${n}`) ? `{P${n}}` : match,
  );
  for (const [, inner] of braced.matchAll(PLACEHOLDER)) {
    if (inner === undefined || !refs.has(inner)) return null;
  }
  return braced;
}

function validDate(value: string | null): string | null {
  if (value === null || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : value;
}

const tidy = (text: string) => text.replace(/\s+/g, " ").trim();
const key = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}{}]+/gu, " ")
    .trim();

/** Objects that name nothing: « quelque chose », « des trucs », "stuff". */
const EMPTY_OBJECTS: ReadonlySet<string> = new Set([
  "quelque",
  "chose",
  "truc",
  "trucs",
  "tache",
  "taches",
  "something",
  "stuff",
  "things",
  "tasks",
]);

/** Words around them that add nothing: articles, pronouns, « demandées ». */
const FILLERS: ReadonlySet<string> = new Set([
  "le",
  "la",
  "les",
  "un",
  "une",
  "des",
  "ca",
  "cela",
  "demandee",
  "demandees",
  "the",
  "some",
  "it",
  "that",
  "this",
  "asked",
]);

/** Verbs that say nothing with only a pronoun after them: « faire ça », "do it". */
const EMPTY_VERBS: ReadonlySet<string> = new Set(["faire", "do"]);

/**
 * An action that says nothing to do: « faire quelque chose », « faire des
 * trucs », « faire ça », "do it". A concrete verb keeps its pronoun
 * (« envoyer ça », « rappeler {P2} »), and a verb alone is an action.
 */
export function isVagueAction(what: string): boolean {
  const [verb, ...rest] = key(what)
    .split(" ")
    .filter((word) => word !== "");
  if (verb === undefined || rest.length === 0) return false;
  if (!rest.every((word) => EMPTY_OBJECTS.has(word) || FILLERS.has(word))) return false;
  return EMPTY_VERBS.has(verb) || rest.some((word) => EMPTY_OBJECTS.has(word));
}

/** Reads one answer of `request`; its items cite segment ids. */
export function readJournalAnswer(request: JournalRequest, text: string): JournalAnswer {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: "not-json" };
  }
  const answer = shapeOf(json);
  if (answer === null) return { ok: false, error: "bad-shape" };
  const dropped: Partial<Record<DropReason, number>> = {};
  const setAside: Partial<Record<SetAsideKind, number>> = {};
  const drop = (reason: DropReason) => {
    dropped[reason] = (dropped[reason] ?? 0) + 1;
  };
  const lines = request.lineSegments.length;
  /** Every cited line must exist; one beyond the overlap at least. */
  const cited = (cite: readonly number[]): number[] | DropReason => {
    if (cite.length === 0) return "bad-cite";
    const unique = [...new Set(cite)];
    if (unique.some((n) => !Number.isInteger(n) || n < 1 || n > lines)) return "bad-cite";
    if (unique.every((n) => n <= request.contextLines)) return "context-only";
    return unique.toSorted((a, b) => a - b).map((n) => request.lineSegments[n - 1] ?? -1);
  };
  const items: JournalDraft[] = [];
  const done: JournalDoneDraft[] = [];
  const seen = new Set<string>();
  for (const event of answer.journal) {
    const body = tidy(event.text);
    if (body === "") {
      drop("empty");
      continue;
    }
    if (body.length > MAX_TEXT_CHARS) {
      drop("too-long");
      continue;
    }
    const withVoices = voicesIn(body, request.refs);
    if (withVoices === null) {
      drop("bad-voice");
      continue;
    }
    const segments = cited(event.cite);
    if (typeof segments === "string") {
      drop(segments);
      continue;
    }
    const id = `e:${key(withVoices)}`;
    if (seen.has(id)) {
      drop("duplicate");
      continue;
    }
    seen.add(id);
    items.push({ kind: "event", text: withVoices, segmentIds: segments });
  }
  for (const commitment of answer.commitments) {
    // Set aside by the model itself: not a commitment.
    const { kind } = commitment;
    if (kind !== "promise" && kind !== "accepted") {
      setAside[kind] = (setAside[kind] ?? 0) + 1;
      if (kind === "done") {
        const what = tidy(commitment.what);
        const withVoices = what === "" ? null : voicesIn(what, request.refs);
        const who = commitment.who;
        const to = commitment.to === who ? null : commitment.to;
        const segments = cited(commitment.cite);
        const id = `d:${who ?? ""}:${key(withVoices ?? "")}`;
        if (
          withVoices !== null &&
          what.length <= MAX_WHAT_CHARS &&
          (who === null || request.refs.has(who)) &&
          (to === null || request.refs.has(to)) &&
          typeof segments !== "string" &&
          !seen.has(id)
        ) {
          seen.add(id);
          done.push({ kind: "done", text: withVoices, who, to, segmentIds: segments });
        }
      }
      continue;
    }
    const what = tidy(commitment.what);
    if (what === "") {
      drop("empty");
      continue;
    }
    if (isVagueAction(what)) {
      drop("vague");
      continue;
    }
    if (what.length > MAX_WHAT_CHARS) {
      drop("too-long");
      continue;
    }
    const braced = voicesIn(what, request.refs);
    // « Tenir {P1} au courant » reads « Me tenir au courant » (Téo, 2026-12-03).
    const withVoices =
      braced === null ? null : selfAsPronoun(braced, request.selfRef, request.language);
    const who = commitment.who;
    const to = commitment.to === who ? null : commitment.to;
    if (
      withVoices === null ||
      (who !== null && !request.refs.has(who)) ||
      (to !== null && !request.refs.has(to))
    ) {
      drop("bad-voice");
      continue;
    }
    const segments = cited(commitment.cite);
    if (typeof segments === "string") {
      drop(segments);
      continue;
    }
    const id = `c:${who ?? ""}:${key(withVoices)}`;
    const dueText = commitment.dueText === null ? null : tidy(commitment.dueText).slice(0, 40);
    const draft: JournalCommitmentDraft = {
      kind: "commitment",
      text: withVoices,
      who,
      to,
      due: validDate(commitment.due),
      dueText: dueText === "" ? null : dueText,
      segmentIds: segments,
    };
    if (seen.has(id)) {
      // The same words twice in one answer: one commitment, with the
      // sentences and the date of both, when nothing tells them apart.
      const index = items.findIndex(
        (item) => item.kind === "commitment" && sameMention(item, draft),
      );
      const kept = items[index];
      if (kept !== undefined && kept.kind === "commitment") {
        items[index] = joinCommitments(kept, draft, "first");
        drop("duplicate");
        continue;
      }
    }
    seen.add(id);
    items.push(draft);
  }
  return { ok: true, items, done, dropped, setAside };
}

/**
 * The windows' items as one list: an item said again is kept once. A
 * repeat has the same kind and voice, and the same words or, for a
 * commitment citing the same first sentence (the windows' overlap), close
 * words. A commitment said again later in the conversation, in other words
 * or another order (« envoyer à {P2} le devis », then « envoyer le devis à
 * {P2} »), is the same one when `sameCommitment` says so: kept once, at
 * its first moment, citing the sentences of both. Two commitments of one
 * sentence ("I'll send it and call him") stay.
 */
export function mergeWindowItems(windows: readonly (readonly JournalDraft[])[]): JournalDraft[] {
  const out: JournalDraft[] = [];
  for (const items of windows) {
    for (const item of items) {
      if (item.kind === "event") {
        if (!out.some((kept) => kept.kind === "event" && key(kept.text) === key(item.text))) {
          out.push(item);
        }
        continue;
      }
      // A commitment repeated by the next window (the same words, or close
      // ones on the same first sentence), or said again later: joined, so
      // no sentence and no date is lost.
      const index = out.findIndex(
        (kept) =>
          kept.kind === "commitment" && (sameMention(kept, item) || sameCommitment(kept, item)),
      );
      const kept = out[index];
      if (kept !== undefined && kept.kind === "commitment") {
        // The same mention seen by two windows keeps its first words.
        out[index] = joinCommitments(kept, item, sameMention(kept, item) ? "first" : "fuller");
        continue;
      }
      out.push(item);
    }
  }
  return out;
}

/**
 * The windows' overlap shows the same mention twice: the same voice, for
 * the same one (or one not said), no two dates, and the same words or close
 * ones on the same first sentence.
 */
function sameMention(a: JournalCommitmentDraft, b: JournalCommitmentDraft): boolean {
  if (a.who !== b.who) return false;
  if (a.to !== null && b.to !== null && a.to !== b.to) return false;
  if (a.due !== null && b.due !== null && a.due !== b.due) return false;
  if (key(a.text) === key(b.text)) return true;
  return a.segmentIds[0] === b.segmentIds[0] && journalTextSimilarity(a.text, b.text) >= 0.5;
}

/**
 * Words that carry no action or object, in French and English: two
 * commitments are compared on the others.
 */
const FUNCTION_WORDS: ReadonlySet<string> = new Set(
  (
    "le la les l un une des de du d a au aux en et ou pour par avec sur sous dans chez que qu qui " +
    "je j tu il elle on nous vous ils elles me m te t se s lui leur leurs ce c cet cette ces " +
    "mon ma mes ton ta tes son sa ses notre nos votre vos y bien " +
    "the an to of for and or with on in at by from it its this that these those " +
    "my your his her their our me you him them us i we they be will"
  ).split(" "),
);

/**
 * A commitment's content as stems of five letters: « envoie » and
 * « envoyer » meet, voices stay, and so do « ne », « pas », "not": a
 * promise and its negation never read the same.
 */
export function commitmentStems(text: string): Set<string> {
  return new Set(
    key(text)
      .split(" ")
      .filter((word) => word !== "" && !FUNCTION_WORDS.has(word))
      .map((word) => (word.startsWith("{") ? word : word.slice(0, 5))),
  );
}

/** How many of two stem sets they share, over all they hold. */
function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const stem of a) if (b.has(stem)) shared += 1;
  return shared / (a.size + b.size - shared);
}

/** Two commitments' content stems must be this alike, measured (journal.test.ts). */
export const SAME_COMMITMENT_OVERLAP = 0.75;

/** « et », « puis », a comma: words that add another object, another action. */
const MORE = /(?:^|\s)(?:et|and|puis|then|ainsi)(?:\s|$)|,/gu;

/** Whether a commitment says not to: « ne », « pas », « jamais », "not", "don't". */
const negated = (text: string) =>
  /(?:^|\s)(?:ne|n|pas|jamais|not|no|never|cannot|(?:don|doesn|didn|won|can|shouldn|wouldn) t)(?:\s|$)/u.test(
    key(text),
  );

/** How many more things a commitment lists: « et », « puis », commas. */
const listed = (text: string) => (text.toLowerCase().match(MORE) ?? []).length;

/**
 * One says it shortly, the other with details (Téo's 0.19.0: one of three
 * words, the other of five): every content word of the short one is in the
 * long one, which adds at most two (`sameCommitment` refuses a second
 * object, « et », a comma).
 * Three words at least: « appeler le plombier » says too little to tell.
 */
function saysMoreOfIt(a: string, b: string): boolean {
  const left = commitmentStems(a);
  const right = commitmentStems(b);
  const [short, long] = left.size <= right.size ? [left, right] : [right, left];
  if (short.size < 3 || long.size - short.size > 2) return false;
  for (const stem of short) if (!long.has(stem)) return false;
  return true;
}

/**
 * Whether two commitments of one conversation are the same one said
 * twice: the same voice does it for the same voice (both said), no two
 * dates that differ, the same people named in its words, and the same
 * action on the same object, in any order or form (« envoyer à {P2} le devis » and « envoyer le devis à {P2} »).
 * « Envoyer le devis » and « envoyer la facture » stay two.
 */
export function sameCommitment(
  a: Pick<JournalCommitmentDraft, "text" | "who" | "to" | "due">,
  b: Pick<JournalCommitmentDraft, "text" | "who" | "to" | "due">,
): boolean {
  if (a.who === null || a.who !== b.who || a.to !== b.to) return false;
  if (a.due !== null && b.due !== null && a.due !== b.due) return false;
  return sameCommitmentWords(a.text, b.text);
}

/**
 * `sameCommitment` on the words alone, voices as `{P2}`: the same people
 * named, as many things listed, and the same action on the same object.
 * The user's marks over a commitment said twice use it (the db).
 */
export function sameCommitmentWords(a: string, b: string): boolean {
  const left = commitmentStems(a);
  const right = commitmentStems(b);
  // The same people named in the words: « à {P2} et {P3} » is not « à {P2} ».
  const voices = (stems: ReadonlySet<string>) =>
    [...stems]
      .filter((stem) => stem.startsWith("{"))
      .toSorted()
      .join(" ");
  if (voices(left) !== voices(right)) return false;
  // One lists more than the other (« le devis et la facture »): two things.
  if (listed(a) !== listed(b)) return false;
  // A promise and its negation (« ne pas envoyer », "don't send").
  if (negated(a) !== negated(b)) return false;
  // Each holds a word the other lacks (« le devis » and « la facture », 300
  // and 500, « ne pas »): another object, not the same said again. Only
  // one may add to the other.
  const onlyLeft = [...left].some((stem) => !right.has(stem));
  const onlyRight = [...right].some((stem) => !left.has(stem));
  if (onlyLeft && onlyRight) return false;
  return overlap(left, right) >= SAME_COMMITMENT_OVERLAP || saysMoreOfIt(a, b);
}

/**
 * The first said, citing the sentences of both, with the date either gave;
 * said again later, in the words that say most of it.
 */
function joinCommitments(
  first: JournalCommitmentDraft,
  again: JournalCommitmentDraft,
  words: "first" | "fuller" = "fuller",
): JournalCommitmentDraft {
  const fuller =
    words === "fuller" && commitmentStems(again.text).size > commitmentStems(first.text).size;
  return {
    ...first,
    text: fuller ? again.text : first.text,
    due: first.due ?? again.due,
    dueText: first.due === null ? again.dueText : first.dueText,
    segmentIds: [...new Set([...first.segmentIds, ...again.segmentIds])],
  };
}

/** The windows' done lines as one list: one a later window repeats is kept once. */
export function mergeWindowDone(
  windows: readonly (readonly JournalDoneDraft[])[],
): JournalDoneDraft[] {
  const out: JournalDoneDraft[] = [];
  for (const lines of windows) {
    for (const line of lines) {
      if (!out.some((kept) => kept.who === line.who && key(kept.text) === key(line.text))) {
        out.push(line);
      }
    }
  }
  return out;
}

const wordsOf = (text: string) =>
  new Set(
    key(text)
      .split(" ")
      .filter((word) => word !== ""),
  );

/** A stored text with its voices named: `{P2}` becomes what `name` gives for that ref. */
export function renderVoices(text: string, name: (ref: string) => string): string {
  return text.replace(PLACEHOLDER, (match, inner: string) =>
    /^P\d+$/.test(inner) ? name(inner) : match,
  );
}

/** Shared words over all words (0 to 1), accents, case and punctuation aside. */
export function journalTextSimilarity(a: string, b: string): number {
  const words = wordsOf;
  const left = words(a);
  const right = words(b);
  if (left.size === 0 && right.size === 0) return 1;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / (left.size + right.size - shared);
}
