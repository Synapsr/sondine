import {
  ChatProviderId,
  EpisodeContext,
  ServiceFailure,
  type ApiServices,
  type ChatProvider,
  type JournalCitation,
  type JournalCommitment,
  type JournalConversation,
  type JournalLine,
  type JournalState,
  type JournalVoice,
} from "@sondine/api";
import {
  captureJournalDecline,
  journalPending,
  journalSettings,
  loadJournalItems,
  loadJournalLine,
  declineJournalDone,
  putJournalDecline,
  removeJournalDecline,
  restoreJournalMarks,
  setJournalMark,
  setJournalSettings,
  transaction,
  type Database,
  type JournalMarkChange,
  type JournalMarkResult,
  type JournalMarksState,
  type JournalRange,
  type StoredJournalItem,
  type UndoAction,
  type UndoOperation,
} from "@sondine/db";
import { lineLanguage, selfAsPronoun, selfLabelAsRef } from "@sondine/core";
import { SweepRefused, type JournalWork } from "./journal-work";

// The journal's procedures (ADR 028): a day, the open commitments, and the
// user's word on a line. Agents read the first two through MCP; nothing
// here quotes a transcript but the sentences a line cites.

export interface JournalServiceDeps {
  readonly db: Database;
  readonly work: JournalWork;
  /** The user's Claude CLI as the journal would use it. */
  readonly claudeStatus: () => Promise<ChatProvider>;
  /** Local day bounds, as Today counts them. */
  readonly dayRange: (day: string | undefined) => JournalRange & { readonly day: string };
  /** The queue looks again now. */
  readonly wake: () => void;
  /** An agent's answer read before the user's word does not leave with the old line (ADR 011). */
  readonly contentChanged: () => void;
  /** Keeps the user's word for ⌘Z (ADR 017); its id undoes it from its notice. */
  readonly record: (operation: UndoOperation) => number;
  readonly now?: () => number;
}

const DAY_MS = 86_400_000;

/** What a word on a line is, for ⌘Z's notice. */
export function markAction(change: JournalMarkChange, kind: string): UndoAction {
  if ("text" in change) return "journal-text";
  if ("due" in change) return "journal-due";
  if (change.status === "done") return "commitment-done";
  if (change.status === "open") return "commitment-open";
  return kind === "commitment" ? "commitment-dismiss" : "line-dismiss";
}

/** A mark no longer reads as the step left it: the whole step is refused. */
class MarkChanged extends Error {
  override readonly name = "MarkChanged";
}

/** Marks put back in order (⌘Z: the last word first), all or none. */
function restoreAll(
  db: Database,
  steps: readonly { readonly target: JournalMarksState; readonly expected: JournalMarksState }[],
): boolean {
  try {
    transaction(db, () => {
      for (const step of steps) {
        if (!restoreJournalMarks(db, step.target, step.expected)) throw new MarkChanged();
      }
    });
    return true;
  } catch (error) {
    if (error instanceof MarkChanged) return false;
    throw error;
  }
}

export function voicesOf(item: StoredJournalItem): JournalVoice[] {
  return Object.entries(item.voices).map(([ref, voice]) => ({
    ref,
    name: voice.name,
    self: voice.self,
    ordinal: voice.ordinal,
    guess:
      voice.guess === null
        ? null
        : {
            person: {
              id: voice.guess.person.id,
              name: voice.guess.person.name,
              self: voice.guess.person.isSelf,
            },
            confidence: Math.max(0, Math.min(1, voice.guess.confidence)),
            recognized: voice.guess.recognized,
          },
  }));
}

/** Sentences as the window shows them, each speaker as the item's voices name it. */
function citationsOf(
  item: StoredJournalItem,
  sentences: StoredJournalItem["citations"],
): JournalCitation[] {
  const voices = voicesOf(item);
  const byLabel = new Map(
    Object.entries(item.voices).map(([ref, voice]) => [
      voice.label,
      voices.find((v) => v.ref === ref),
    ]),
  );
  return sentences.map((citation) => ({
    episodeId: citation.episodeId,
    segmentId: citation.segmentId,
    startMs: citation.startMs,
    endMs: citation.endMs,
    speaker: citation.speakerLabel === null ? null : (byLabel.get(citation.speakerLabel) ?? null),
    text: citation.text,
  }));
}

function lineOf(item: StoredJournalItem): JournalLine {
  const voices = voicesOf(item);
  const citations = citationsOf(item, item.citations);
  return {
    itemId: item.itemId,
    markId: item.markId,
    episodeId: item.episodeId,
    text: item.text,
    voices,
    edited: item.edited,
    status: item.status,
    stale: item.stale,
    startMs: item.startMs,
    citations,
  };
}

/** The user's ref in a line without one: a label written out is still the user. */
const SELF = "self";

/**
 * A commitment as every reader gets it: the window, the iPhone, an agent. The
 * model's words with the user as a pronoun, never « Moi » as a name (Téo,
 * 2026-12-03: « Tenir Moi au courant »): the journal writes them so since,
 * and one written before reads so too (ADR 028), in the language its pass
 * wrote it in, or its own words say; a line neither tells stays as written.
 * « Moi » an older model wrote out, inside a sentence, reads as the user
 * too. The user's own words stay.
 */
export function commitmentOf(item: StoredJournalItem): JournalCommitment {
  const line = lineOf(item);
  const voice = (ref: string | null) =>
    ref === null ? null : (line.voices.find((candidate) => candidate.ref === ref) ?? null);
  const self = line.voices.find((candidate) => candidate.self)?.ref ?? null;
  const language =
    item.language === "fr" || item.language === "en" ? item.language : lineLanguage(line.text);
  return {
    ...line,
    text:
      line.edited || language === null
        ? line.text
        : // « Moi » an older model wrote out reads as the user too (Téo's journal, 2026-12-03).
          selfAsPronoun(selfLabelAsRef(line.text, self ?? SELF, language), self ?? SELF, language),
    doneHint:
      item.doneHint === null
        ? null
        : {
            doneId: item.doneHint.doneId,
            episodeId: item.doneHint.episodeId,
            startMs: item.doneHint.startMs,
            // Its own conversation's voices: named by the sentences' speakers, as read now.
            citations: item.doneHint.citations.map((citation) => ({
              episodeId: citation.episodeId,
              segmentId: citation.segmentId,
              startMs: citation.startMs,
              endMs: citation.endMs,
              speaker: null,
              text: citation.text,
            })),
          },
    // Only the user's Claude's brief shows; this Mac's waits until it measures reliable.
    brief:
      item.brief === null || !item.brief.byProvider
        ? null
        : {
            status: item.brief.status,
            title: item.brief.title,
            context: item.brief.context,
            citations: citationsOf(item, item.brief.citations),
          },
    who: voice(item.whoRef),
    to: voice(item.toRef),
    due: item.due,
    dueText: item.dueText,
  };
}

export function makeJournalServices(deps: JournalServiceDeps): ApiServices["journal"] {
  const { db, work } = deps;
  const now = deps.now ?? Date.now;

  const stateOf = (range: JournalRange): JournalState => {
    const settings = journalSettings(db);
    const engine = work.engine();
    // A day the user asked to write again counts what it still has to.
    const counts =
      engine === null
        ? { pending: 0, failed: 0 }
        : journalPending(db, work.configKey(), work.requestedRange(range) ?? range);
    const writing = work.current();
    return {
      installed: engine !== null,
      enabled: settings.enabled,
      language: settings.language,
      pending: counts.pending,
      failed: counts.failed,
      writing:
        writing !== null &&
        db
          .statement(
            "SELECT 1 AS present FROM episodes WHERE id = ? AND started_at_ms >= ? AND started_at_ms < ?",
          )
          .get(writing, range.fromMs, range.toMs) !== undefined,
      requested: work.isRequested(range),
      writer: work.writer(),
      writerMoved: settings.writerMoved,
      writerAwaitsYes: work.awaitsYes(),
      claudePaused: work.claudePaused(),
      provider: ChatProviderId.safeParse(work.provider()).data ?? "claude",
    };
  };

  const episodeRows = (ids: readonly number[]) =>
    new Map(
      db
        .statement(
          `SELECT id, started_at_ms, ended_at_ms, context FROM episodes
           WHERE id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify(ids))
        .map((row) => [
          Number(row["id"]),
          {
            startedAtMs: Number(row["started_at_ms"]),
            endedAtMs: row["ended_at_ms"] === null ? null : Number(row["ended_at_ms"]),
            context: EpisodeContext.safeParse(row["context"]).data ?? null,
          },
        ]),
    );

  return {
    day: async (input) => {
      const range = deps.dayRange(input.day);
      const items = loadJournalItems(db, range);
      const conversations = new Map<number, JournalLine[]>();
      for (const item of items) {
        if (item.kind !== "event" || item.status === "dismissed") continue;
        const lines = conversations.get(item.episodeId) ?? [];
        lines.push(lineOf(item));
        conversations.set(item.episodeId, lines);
      }
      const episodes = episodeRows([...conversations.keys()]);
      const listed: JournalConversation[] = [];
      for (const [episodeId, lines] of conversations) {
        const episode = episodes.get(episodeId);
        if (episode === undefined) continue;
        listed.push({ episodeId, ...episode, lines });
      }
      listed.sort((a, b) => a.startedAtMs - b.startedAtMs);
      return {
        day: range.day,
        state: stateOf(range),
        conversations: listed,
        commitments: items.filter((item) => item.kind === "commitment").map(commitmentOf),
      };
    },
    commitments: async (input) => {
      const beforeMs = input.beforeMs ?? now();
      const fromMs = beforeMs - input.days * DAY_MS;
      const items = loadJournalItems(db, { fromMs, toMs: beforeMs, kind: "commitment" }).filter(
        (item) =>
          input.status === "all"
            ? true
            : input.status === "done"
              ? item.status === "done"
              : item.status === "open",
      );
      // Newest conversation first, as the window counts them: by their start.
      const starts = episodeRows([...new Set(items.map((item) => item.episodeId))]);
      const startOf = (item: StoredJournalItem) =>
        starts.get(item.episodeId)?.startedAtMs ?? item.startMs;
      const ordered = items.toSorted(
        (a, b) => startOf(b) - startOf(a) || b.episodeId - a.episodeId || b.startMs - a.startMs,
      );
      const last = input.limit === undefined ? undefined : ordered[input.limit - 1];
      if (last === undefined || ordered.length === input.limit) {
        return { commitments: ordered.map(commitmentOf), nextBeforeMs: fromMs };
      }
      // Cut after the conversations that start in the last kept one's
      // millisecond: the next page, before it, skips none and repeats none.
      const boundary = startOf(last);
      const kept = ordered.filter((item) => startOf(item) >= boundary);
      return { commitments: kept.map(commitmentOf), nextBeforeMs: boundary };
    },
    mark: async (input) => {
      const targets = [{ itemId: input.itemId, markId: input.markId }, ...(input.also ?? [])];
      // One word, on one line or several chosen: all or none, one ⌘Z step. A
      // line changed since refuses the whole word, so none is reported done unseen.
      let done: Extract<JournalMarkResult, { ok: true }>[];
      try {
        done = transaction(db, () =>
          targets.map((target) => {
            const word = setJournalMark(db, target, input.change, now());
            if (!word.ok) throw new MarkChanged();
            return word;
          }),
        );
      } catch (error) {
        if (!(error instanceof MarkChanged)) throw error;
        throw new ServiceFailure("not-found", "this line changed since: read the journal again");
      }
      const [shown] = done;
      if (shown === undefined) {
        throw new ServiceFailure("not-found", "this line changed since: read the journal again");
      }
      deps.contentChanged();
      const { markId } = shown;
      const changed = done.filter(
        (word) => JSON.stringify(word.before) !== JSON.stringify(word.after),
      );
      if (changed.length === 0) return { markId, step: null };
      const kind = shown.line?.kind ?? shown.after.marks[0]?.kind ?? shown.before.marks[0]?.kind;
      const lines = done.flatMap((word) => (word.line === null ? [] : [word.line]));
      const step = deps.record({
        action: markAction(input.change, kind ?? "commitment"),
        where: {
          episodeIds: [...new Set(lines.map((line) => line.episodeId))],
          personIds: [],
          journal: true,
          line: shown.line,
          others: done.length - 1,
        },
        undo: () => {
          const back = changed.toReversed().map((word) => ({
            target: word.before,
            expected: word.after,
          }));
          if (!restoreAll(db, back)) return { ok: false, reason: "changed" };
          deps.contentChanged();
          return { ok: true, removed: [], kept: [] };
        },
        redo: () => {
          const again = changed.map((word) => ({ target: word.after, expected: word.before }));
          if (!restoreAll(db, again)) return { ok: false, reason: "changed" };
          deps.contentChanged();
          return { ok: true, removed: [], kept: [] };
        },
      });
      return { markId, step };
    },
    sweep: async () => work.sweepStatus(),
    setSweep: async (input) => {
      try {
        const status = work.setSweep(input.action);
        if (input.action !== "pause") deps.wake();
        return status;
      } catch (error) {
        if (error instanceof SweepRefused) {
          throw new ServiceFailure("invalid-input", "turn on the discussion with Claude first");
        }
        throw error;
      }
    },
    declineDone: async (input) => {
      const declineId = declineJournalDone(db, {
        itemId: input.itemId,
        doneId: input.doneId,
        nowMs: now(),
      });
      const decline = declineId === null ? null : captureJournalDecline(db, declineId);
      if (decline === null) {
        throw new ServiceFailure("not-found", "this line changed since: read the journal again");
      }
      deps.contentChanged();
      const line = loadJournalLine(db, input.itemId);
      const step = deps.record({
        action: "done-decline",
        where: {
          episodeIds: line === null ? [] : [line.episodeId],
          personIds: [],
          journal: true,
          line,
          others: 0,
        },
        undo: () => {
          if (!removeJournalDecline(db, decline)) return { ok: false, reason: "changed" };
          deps.contentChanged();
          return { ok: true, removed: [], kept: [] };
        },
        redo: () => {
          if (!putJournalDecline(db, decline)) return { ok: false, reason: "changed" };
          deps.contentChanged();
          return { ok: true, removed: [], kept: [] };
        },
      });
      return { step };
    },
    request: async (input) => {
      const range = deps.dayRange(input.day);
      work.request(range, input.rewrite === true);
      deps.wake();
      return stateOf(range);
    },
    settings: async (input) => {
      const settings = setJournalSettings(
        db,
        {
          ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
          ...(input.language === undefined ? {} : { language: input.language }),
          ...(input.writerMovedSeen === true ? { writerMoved: false } : {}),
        },
        now(),
      );
      if (input.enabled === true) deps.wake();
      return settings;
    },
    claude: () => deps.claudeStatus(),
  };
}
