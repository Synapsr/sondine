import { transaction, type Database } from "./database";
import { journalSettings, type JournalWriter } from "./journal-settings";
import { int, intOrNull, str, strOrNull, type Row } from "./rows";
import type { ChatRole } from "./schema/enums";

// Discussions with an agent (ADR 027): the switch (off by default), the
// provider, model and effort Téo last chose, and the discussions themselves,
// kept across launches. What each agent read is recorded (`chat_reads`) so a
// deletion erases exactly the discussions that may quote what went.

const ENABLED_KEY = "chat.enabled";
const CHOICE_KEY = "chat.choice";
/** The yes before ADR 063: a number, Claude's alone. Copied once into `ai.consent`, never written. */
const OLD_CONSENT_KEY = "chat.consent";
/** One yes per provider and dialog version (ADR 063): `{ claude: { version } }`. */
const CONSENT_KEY = "ai.consent";
/** The model and effort the journal's passes use (ADR 063), apart from « Demander »'s. */
const JOURNAL_CHOICE_KEY = "ai.journalChoice";
/** The providers turned on besides Claude, whose switch stays `chat.enabled` (the row 0.19 reads). */
const PROVIDERS_KEY = "ai.enabled";
/** Sondine's checks of the tools Codex offers (ADR 063), by version, model and its metadata. */
const CODEX_CHECKS_KEY = "ai.codexChecks";

/**
 * The version of what the user agreed leaves the Mac when they turned the
 * discussion on (ADR 027). 1: what they write and what the agent reads,
 * nothing without a message. 2 (2026-12-03): also, on its own after every
 * conversation, its transcript for the journal written by their Claude
 * (ADR 028). 3 (2026-12-05): the journal's transcript goes with the names
 * the user gave its voices. 4 (2026-12-10): also each dictation to clean
 * when the user chooses Claude for it (ADR 064). A yes to one version never
 * becomes a yes to a later one; the journal still goes on a yes to 3.
 */
export const CHAT_CONSENT_VERSION = 4;

/** Claude's journal, as version 3 of its dialog said it (ADR 063): a yes to 3 or later. */
const CLAUDE_JOURNAL_CONSENT_VERSION = 3;

/** Claude's dialog that names dictations (ADR 064): what a cleanup with Claude needs. */
export const CLAUDE_DICTATION_CONSENT_VERSION = 4;

/**
 * Codex's dialog (ADR 063), apart from Claude's: changing one provider's
 * dialog never asks again for another's. 3 said the journal alone; 4
 * (2026-12-05) also the discussion: a yes to 3 is a yes to neither.
 */
export const CODEX_CONSENT_VERSION = 4;

/**
 * Antigravity's dialog (ADR 063), its own: 1 said the journal alone, to
 * Google; 2 (2026-12-05) also the discussion: a yes to 1 is a yes to neither.
 */
export const ANTIGRAVITY_CONSENT_VERSION = 2;

/** The version of its dialog a provider's yes must be to. */
export const consentVersion = (provider: string): number =>
  provider === "codex"
    ? CODEX_CONSENT_VERSION
    : provider === "antigravity"
      ? ANTIGRAVITY_CONSENT_VERSION
      : CHAT_CONSENT_VERSION;

/** The version a yes to the journal had before the names went (`carryAiSettings`). */
const JOURNAL_BEFORE_NAMES_VERSION = 2;

export interface ChatChoice {
  readonly provider: string;
  readonly model: string;
  readonly effort: string | null;
}

const write = (db: Database, key: string, value: unknown, nowMs: number) =>
  db
    .statement(
      `INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at_ms = excluded.updated_at_ms`,
    )
    .run(key, JSON.stringify(value), nowMs);

const read = (db: Database, key: string): unknown => {
  const row = db.statement("SELECT value FROM settings WHERE key = ?").get(key);
  return row === undefined ? undefined : JSON.parse(str(row, "value"));
};

export function chatEnabled(db: Database): boolean {
  return read(db, ENABLED_KEY) === true;
}

/** The providers' yeses as stored, or null before `ai.consent` exists. */
function consents(db: Database): Record<string, unknown> | null {
  const all = read(db, CONSENT_KEY);
  return typeof all === "object" && all !== null && !Array.isArray(all)
    ? (all as Record<string, unknown>)
    : null;
}

/**
 * The version of the dialog the user said yes to for a provider (ADR 063),
 * 0 when none: read from `ai.consent` alone, which every request that
 * leaves depends on.
 */
export function providerConsent(db: Database, provider: string): number {
  const entry = consents(db)?.[provider];
  if (typeof entry !== "object" || entry === null) return 0;
  const { version } = entry as Record<string, unknown>;
  return typeof version === "number" && Number.isInteger(version) && version > 0 ? version : 0;
}

/**
 * At core's start: the yes kept by an older Sondine into `ai.consent`, so
 * nobody who said yes is asked again; and, once, the journal's model from
 * the one last used in « Demander », which it followed until then
 * (afterwards the two choices are apart).
 *
 * The first time, the whole yes is carried: `chat.consent`, version 1 for a
 * switch turned on before versions were kept, version 2 for whoever had
 * chosen Claude for the journal before it moved to Agents (ADR 027). Every
 * time, an explicit `chat.consent` above the yes kept here is taken too:
 * someone back from 0.19, where they agreed to the journal, finds that yes
 * again. Nothing is ever lowered, and `chat.enabled` is never touched.
 * Without the development build's fakes (`lab`), the yeses given to them
 * are dropped (`forgetLabYeses`).
 */
export const claudeConsent = (db: Database): number => providerConsent(db, "claude");

/** The other providers' switches, as stored. */
function switches(db: Database): Record<string, unknown> {
  const all = read(db, PROVIDERS_KEY);
  return typeof all === "object" && all !== null && !Array.isArray(all)
    ? (all as Record<string, unknown>)
    : {};
}

/** Whether a provider is turned on: Claude by `chat.enabled`, the others by `ai.enabled`. */
export function providerEnabled(db: Database, provider: string): boolean {
  return provider === "claude" ? chatEnabled(db) : switches(db)[provider] === true;
}

/** Whether any provider is on: discussions, and the keys the relay takes, exist then. */
export function anyProviderEnabled(db: Database): boolean {
  return chatEnabled(db) || Object.values(switches(db)).some((on) => on === true);
}

/**
 * Turning a provider on is a yes to what its dialog says now
 * (`CHAT_CONSENT_VERSION`); off keeps the yes. Claude's switch is
 * `chat.enabled` (`setChatEnabled`). A development build's fake in a
 * provider's place (`lab`) marks its yes: one given to the fake, where
 * nothing leaves, is never a yes to the real provider (`carryAiSettings`).
 */
export function setProviderEnabled(
  db: Database,
  provider: string,
  enabled: boolean,
  nowMs: number,
  options: { readonly lab?: boolean } = {},
): void {
  if (provider === "claude") {
    setChatEnabled(db, enabled, nowMs);
    return;
  }
  transaction(db, () => {
    write(db, PROVIDERS_KEY, { ...switches(db), [provider]: enabled }, nowMs);
    if (enabled) {
      const version = consentVersion(provider);
      const yes = options.lab === true ? { version, lab: true } : { version };
      write(db, CONSENT_KEY, { ...consents(db), [provider]: yes }, nowMs);
    }
  });
}

/**
 * Without the development build's fakes, what they were given is dropped:
 * their yes, their switch and the journal's model chosen among theirs. The
 * real provider in their place asks its own dialog again.
 */
function forgetLabYeses(db: Database, nowMs: number): void {
  const all = consents(db);
  if (all === null) return;
  const lab = Object.keys(all).filter((provider) => {
    const entry = all[provider];
    return (
      typeof entry === "object" &&
      entry !== null &&
      (entry as Record<string, unknown>)["lab"] === true
    );
  });
  if (lab.length === 0) return;
  const kept = Object.fromEntries(
    Object.entries(all).filter(([provider]) => !lab.includes(provider)),
  );
  write(db, CONSENT_KEY, kept, nowMs);
  const on = switches(db);
  write(
    db,
    PROVIDERS_KEY,
    Object.fromEntries(Object.entries(on).filter(([provider]) => !lab.includes(provider))),
    nowMs,
  );
  const chosen = journalChoice(db);
  if (chosen !== null && lab.includes(chosen.provider)) write(db, JOURNAL_CHOICE_KEY, null, nowMs);
}

export function carryAiSettings(
  db: Database,
  nowMs: number,
  options: { readonly lab?: boolean } = {},
): void {
  transaction(db, () => {
    if (options.lab !== true) forgetLabYeses(db, nowMs);
    const old = read(db, OLD_CONSENT_KEY);
    // No older Sondine asked for the names: its yes is at most the one before them.
    const explicit =
      typeof old === "number" && Number.isInteger(old) && old > 0
        ? Math.min(old, JOURNAL_BEFORE_NAMES_VERSION)
        : 0;
    const first = consents(db)?.["claude"] === undefined;
    const version = first
      ? Math.max(
          explicit,
          chatEnabled(db) ? 1 : 0,
          journalSettings(db).claudeBefore ? JOURNAL_BEFORE_NAMES_VERSION : 0,
        )
      : explicit;
    if (version > claudeConsent(db)) {
      write(db, CONSENT_KEY, { ...consents(db), claude: { version } }, nowMs);
    }
    // `null` once carried: a later choice in « Demander » never reaches the journal.
    if (read(db, JOURNAL_CHOICE_KEY) === undefined) {
      write(db, JOURNAL_CHOICE_KEY, chatChoice(db), nowMs);
    }
  });
}

/**
 * Turning the discussion on is a yes to what the dialog says now
 * (`CHAT_CONSENT_VERSION`). On or off, `chat.enabled` is written too: the
 * row an older Sondine reads, so going back turns nothing on that was off.
 */
export function setChatEnabled(db: Database, enabled: boolean, nowMs: number): void {
  transaction(db, () => {
    write(db, ENABLED_KEY, enabled, nowMs);
    if (enabled) {
      write(db, CONSENT_KEY, { ...consents(db), claude: { version: CHAT_CONSENT_VERSION } }, nowMs);
    }
  });
}

/**
 * Whether the user agreed that the journal's text goes to a provider on its
 * own: the dialog that says so (`CHAT_CONSENT_VERSION`), in `ai.consent`. A
 * yes to Claude's discussion alone, given before, is not one.
 */
export function chatJournalAccepted(db: Database, provider = "claude"): boolean {
  return (
    providerConsent(db, provider) >=
    (provider === "claude" ? CLAUDE_JOURNAL_CONSENT_VERSION : consentVersion(provider))
  );
}

/**
 * Whether a dictation may go to the user's Claude to be cleaned (ADR 064):
 * Claude turned on, and a yes to the dialog that names dictations.
 */
export function claudeDictationAccepted(db: Database): boolean {
  return chatEnabled(db) && claudeConsent(db) >= CLAUDE_DICTATION_CONSENT_VERSION;
}

/**
 * The provider chosen for the journal (Settings ▸ IA, ADR 063); before one
 * is, the first this build drives (`known`, Claude first) that is on and
 * agreed to for the journal, as Settings shows it; else Claude. Null when
 * the one chosen is not driven by this build.
 */
export function journalProviderOf(db: Database, known: readonly string[]): string | null {
  const chosen = journalChoice(db)?.provider;
  if (chosen !== undefined) return known.includes(chosen) ? chosen : null;
  return (
    known.find((provider) => providerEnabled(db, provider) && chatJournalAccepted(db, provider)) ??
    "claude"
  );
}

/**
 * Who writes the journal's text: the user's AI provider when it is on
 * (Settings ▸ IA) and they agreed to what the journal sends, this Mac
 * otherwise. `claude` names any provider, the value the journal kept from
 * when Claude was the only one.
 */
export function journalWriterOf(
  db: Database,
  known: readonly string[] = ["claude"],
): JournalWriter {
  const provider = journalProviderOf(db, known);
  return provider !== null && providerEnabled(db, provider) && chatJournalAccepted(db, provider)
    ? "claude"
    : "device";
}

/** The journal's provider is on, but the user has not yet agreed the journal goes with it. */
export function journalAwaitsYes(db: Database, known: readonly string[] = ["claude"]): boolean {
  const provider = journalProviderOf(db, known);
  return provider !== null && providerEnabled(db, provider) && !chatJournalAccepted(db, provider);
}

/** The model and effort the journal uses, null until the user chose one (ADR 063). */
export function journalChoice(db: Database): ChatChoice | null {
  return choiceOf(read(db, JOURNAL_CHOICE_KEY));
}

export function setJournalChoice(db: Database, choice: ChatChoice, nowMs: number): void {
  write(db, JOURNAL_CHOICE_KEY, choice, nowMs);
}

export function chatChoice(db: Database): ChatChoice | null {
  return choiceOf(read(db, CHOICE_KEY));
}

function choiceOf(value: unknown): ChatChoice | null {
  if (typeof value !== "object" || value === null) return null;
  const { provider, model, effort } = value as Record<string, unknown>;
  if (typeof provider !== "string" || typeof model !== "string") return null;
  return { provider, model, effort: typeof effort === "string" ? effort : null };
}

export function setChatChoice(db: Database, choice: ChatChoice, nowMs: number): void {
  write(db, CHOICE_KEY, choice, nowMs);
}

export interface StoredChatDiscussion {
  readonly id: number;
  readonly title: string;
  readonly provider: string;
  readonly model: string;
  readonly effort: string | null;
  readonly startedAtMs: number;
  readonly updatedAtMs: number;
  /** Where the user opened the agent, as stored (JSON); core checks its shape. */
  readonly focus: unknown;
  readonly limited: boolean;
}

export interface StoredChatMessage {
  readonly id: number;
  readonly role: ChatRole;
  readonly text: string;
  readonly atMs: number;
  readonly tools: readonly unknown[];
  readonly streaming: boolean;
  readonly stopped: boolean;
  readonly failure: { readonly code: string; readonly message: string } | null;
}

/** What one tool call returned of Sondine's content, by id. */
export interface ChatReads {
  readonly episodes: readonly number[];
  readonly people: readonly number[];
  readonly items: readonly number[];
}

const DISCUSSION_COLUMNS =
  "id, title, provider, model, effort, started_at_ms, updated_at_ms, focus, limited";

function discussionOf(row: Row): StoredChatDiscussion {
  return {
    id: int(row, "id"),
    title: str(row, "title"),
    provider: str(row, "provider"),
    model: str(row, "model"),
    effort: strOrNull(row, "effort"),
    startedAtMs: int(row, "started_at_ms"),
    updatedAtMs: int(row, "updated_at_ms"),
    focus: parseFocus(strOrNull(row, "focus")),
    limited: int(row, "limited") === 1,
  };
}

function parseFocus(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function messageOf(row: Row): StoredChatMessage {
  const failure = strOrNull(row, "failure");
  return {
    id: int(row, "id"),
    role: str(row, "role") === "user" ? "user" : "agent",
    text: str(row, "text"),
    atMs: int(row, "at_ms"),
    tools: JSON.parse(str(row, "tools")) as unknown[],
    streaming: int(row, "streaming") === 1,
    stopped: int(row, "stopped") === 1,
    failure: failure === null ? null : (JSON.parse(failure) as StoredChatMessage["failure"]),
  };
}

export function createChatDiscussion(
  db: Database,
  input: {
    readonly title: string;
    readonly provider: string;
    readonly model: string;
    readonly effort: string | null;
    readonly nowMs: number;
    /** Where the user opened the agent (ADR 037), stored as JSON; null for everything. */
    readonly focus?: unknown;
    readonly limited?: boolean;
  },
): number {
  const result = db
    .statement(
      `INSERT INTO chat_discussions (title, provider, model, effort, started_at_ms, updated_at_ms,
         focus, limited)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.title,
      input.provider,
      input.model,
      input.effort,
      input.nowMs,
      input.nowMs,
      input.focus == null ? null : JSON.stringify(input.focus),
      input.limited === true ? 1 : 0,
    );
  return Number(result.lastInsertRowid);
}

/** « Limiter » on or off (ADR 037); false when the discussion is gone. */
export function setChatDiscussionLimited(
  db: Database,
  discussionId: number,
  limited: boolean,
): boolean {
  return (
    db
      .statement("UPDATE chat_discussions SET limited = ? WHERE id = ?")
      .run(limited ? 1 : 0, discussionId).changes > 0
  );
}

/** The provider, model and effort of the discussion's last message. */
export function setChatDiscussionChoice(
  db: Database,
  discussionId: number,
  choice: { readonly provider: string; readonly model: string; readonly effort: string | null },
  nowMs: number,
): void {
  db.statement(
    `UPDATE chat_discussions SET provider = ?, model = ?, effort = ?, updated_at_ms = ? WHERE id = ?`,
  ).run(choice.provider, choice.model, choice.effort, nowMs, discussionId);
}

/** Newest first. */
export function listChatDiscussions(db: Database, limit = 500): StoredChatDiscussion[] {
  return db
    .statement(
      `SELECT ${DISCUSSION_COLUMNS} FROM chat_discussions ORDER BY updated_at_ms DESC, id DESC LIMIT ?`,
    )
    .all(limit)
    .map(discussionOf);
}

export function chatDiscussion(db: Database, discussionId: number): StoredChatDiscussion | null {
  const row = db
    .statement(`SELECT ${DISCUSSION_COLUMNS} FROM chat_discussions WHERE id = ?`)
    .get(discussionId);
  return row === undefined ? null : discussionOf(row);
}

export function chatMessages(db: Database, discussionId: number): StoredChatMessage[] {
  return db
    .statement(
      `SELECT id, role, text, at_ms, tools, streaming, stopped, failure
       FROM chat_messages WHERE discussion_id = ? ORDER BY id`,
    )
    .all(discussionId)
    .map(messageOf);
}

export function addChatMessage(
  db: Database,
  input: {
    readonly discussionId: number;
    readonly role: ChatRole;
    readonly text: string;
    readonly atMs: number;
    readonly streaming: boolean;
  },
): number {
  return transaction(db, () => {
    const result = db
      .statement(
        `INSERT INTO chat_messages (discussion_id, role, text, at_ms, streaming)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(input.discussionId, input.role, input.text, input.atMs, input.streaming ? 1 : 0);
    db.statement("UPDATE chat_discussions SET updated_at_ms = ? WHERE id = ?").run(
      input.atMs,
      input.discussionId,
    );
    return Number(result.lastInsertRowid);
  });
}

/** An answer that ended: its text, its reads, and whether it was stopped or failed. */
export function finishChatMessage(
  db: Database,
  messageId: number,
  input: {
    readonly text: string;
    readonly tools: readonly unknown[];
    readonly stopped: boolean;
    readonly failure: { readonly code: string; readonly message: string } | null;
  },
): void {
  db.statement(
    `UPDATE chat_messages SET text = ?, tools = ?, stopped = ?, failure = ?, streaming = 0
     WHERE id = ?`,
  ).run(
    input.text,
    JSON.stringify(input.tools),
    input.stopped ? 1 : 0,
    input.failure === null ? null : JSON.stringify(input.failure),
    messageId,
  );
}

/** Answers left streaming by a core that stopped: they end as stopped. */
export function settleInterruptedChatMessages(db: Database): number {
  return Number(
    db.statement("UPDATE chat_messages SET streaming = 0, stopped = 1 WHERE streaming = 1").run()
      .changes,
  );
}

/** Deletes a discussion with its messages and reads; false when it did not exist. */
export function deleteChatDiscussion(db: Database, discussionId: number): boolean {
  return (
    Number(db.statement("DELETE FROM chat_discussions WHERE id = ?").run(discussionId).changes) > 0
  );
}

/**
 * Records what a call returned: each episode at its current input
 * generation, people and items that exist. The first generation read stays:
 * a later read of a changed episode does not make the earlier answers, which
 * may quote the older words, fresh again.
 */
export function recordChatReads(db: Database, discussionId: number, reads: ChatReads): void {
  transaction(db, () => {
    const episode = db.statement(
      `INSERT INTO chat_reads (discussion_id, kind, ref_id, generation)
       SELECT ?, 'episode', id, input_generation FROM episodes WHERE id = ?
       ON CONFLICT (discussion_id, kind, ref_id) DO NOTHING`,
    );
    const person = db.statement(
      `INSERT INTO chat_reads (discussion_id, kind, ref_id)
       SELECT ?, 'person', id FROM people WHERE id = ?
       ON CONFLICT (discussion_id, kind, ref_id) DO NOTHING`,
    );
    const item = db.statement(
      `INSERT INTO chat_reads (discussion_id, kind, ref_id)
       SELECT ?, 'item', id FROM context_items WHERE id = ?
       ON CONFLICT (discussion_id, kind, ref_id) DO NOTHING`,
    );
    for (const id of new Set(reads.episodes)) episode.run(discussionId, id);
    for (const id of new Set(reads.people)) person.run(discussionId, id);
    for (const id of new Set(reads.items)) item.run(discussionId, id);
  });
}

/**
 * Discussions that read something since deleted or changed: an episode gone
 * or at another input generation (a passage deleted, regrouped), a person
 * or an item of context gone, or an annotation whose card the user removed
 * (hidden, ADR 065: its discussions go then, and never come back with ⌘Z).
 */
export function staleChatDiscussions(db: Database): number[] {
  return db
    .statement(
      `SELECT DISTINCT r.discussion_id AS id FROM chat_reads r
       LEFT JOIN episodes e ON r.kind = 'episode' AND e.id = r.ref_id
       LEFT JOIN people p ON r.kind = 'person' AND p.id = r.ref_id
       LEFT JOIN context_items c ON r.kind = 'item' AND c.id = r.ref_id
       WHERE (r.kind = 'episode' AND (e.id IS NULL OR e.input_generation IS NOT r.generation))
          OR (r.kind = 'person' AND p.id IS NULL)
          OR (r.kind = 'item' AND (c.id IS NULL OR EXISTS (
               SELECT 1 FROM context_annotations a
               WHERE a.item_id = r.ref_id AND a.removed_at_ms IS NOT NULL)))
       ORDER BY r.discussion_id`,
    )
    .all()
    .map((row) => int(row, "id"));
}

/** Discussions that read any of these episodes (a person's, before they go). */
export function chatDiscussionsReading(db: Database, episodeIds: readonly number[]): number[] {
  const ids = [...new Set(episodeIds)];
  if (ids.length === 0) return [];
  const found = new Set<number>();
  const statement = db.statement(
    "SELECT discussion_id AS id FROM chat_reads WHERE kind = 'episode' AND ref_id = ?",
  );
  for (const id of ids) for (const row of statement.all(id)) found.add(int(row, "id"));
  return [...found].toSorted((a, b) => a - b);
}

/**
 * Whether a discussion read this episode and it is still as read then: the
 * same input generation (no passage deleted, nothing regrouped). An excerpt
 * in an answer shows only such an episode (ADR 027).
 */
export function chatReadEpisode(
  db: Database,
  discussionId: number,
  episodeId: number,
): "read" | "changed" | "not-read" {
  const row = db
    .statement(
      `SELECT r.generation IS e.input_generation AS same, e.id IS NOT NULL AS present
       FROM chat_reads r LEFT JOIN episodes e ON e.id = r.ref_id
       WHERE r.discussion_id = ? AND r.kind = 'episode' AND r.ref_id = ?`,
    )
    .get(discussionId, episodeId);
  if (row === undefined) return "not-read";
  return int(row, "present") === 1 && int(row, "same") === 1 ? "read" : "changed";
}

/** How many reads a discussion holds (diagnostics and tests). */
export function chatReadCount(db: Database, discussionId: number): number {
  const row = db
    .statement("SELECT count(*) AS n FROM chat_reads WHERE discussion_id = ?")
    .get(discussionId);
  return row === undefined ? 0 : (intOrNull(row, "n") ?? 0);
}

/** The checks kept, as stored: `{ "<version>|<model>|<fingerprint>": "ok" | "refused" }`. */
function codexChecks(db: Database): Record<string, unknown> {
  const all = read(db, CODEX_CHECKS_KEY);
  return typeof all === "object" && all !== null && !Array.isArray(all)
    ? (all as Record<string, unknown>)
    : {};
}

/** What Sondine's check found for a Codex version and model's metadata, or null before it ran. */
export function codexCheck(db: Database, key: string): "ok" | "refused" | null {
  const found = codexChecks(db)[key];
  return found === "ok" || found === "refused" ? found : null;
}

/** Keeps a check's outcome: only one Sondine is sure of (never a check that could not run). */
export function setCodexCheck(db: Database, key: string, ok: boolean, nowMs: number): void {
  write(db, CODEX_CHECKS_KEY, { ...codexChecks(db), [key]: ok ? "ok" : "refused" }, nowMs);
}

const CODEX_LAST_KEY = "ai.codexLast";

/** What the journal's last pass found for Codex: its version, and whether its tools were held. */
export function codexLast(db: Database): { readonly version: string; readonly ok: boolean } | null {
  const last = read(db, CODEX_LAST_KEY);
  if (typeof last !== "object" || last === null) return null;
  const { version, ok } = last as Record<string, unknown>;
  return typeof version === "string" && typeof ok === "boolean" ? { version, ok } : null;
}

export function setCodexLast(db: Database, version: string, ok: boolean, nowMs: number): void {
  write(db, CODEX_LAST_KEY, { version, ok }, nowMs);
}

/**
 * Whether the user agreed to what a discussion with a provider sends: any
 * yes to Claude's dialog (version 1 said the discussion already); for
 * another provider, a yes to its dialog as it reads now.
 */
export function discussionAccepted(db: Database, provider: string): boolean {
  const version = providerConsent(db, provider);
  return provider === "claude" ? version > 0 : version >= consentVersion(provider);
}
