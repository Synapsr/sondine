import {
  buildBriefRequests,
  buildCommitmentCheck,
  buildDoneChecks,
  donePairs,
  MAX_DONE_PAIRS,
  mergeWindowDone,
  readDoneCheck,
  withRoles,
  buildJournalRequest,
  JOURNAL_BRIEF_VERSION,
  JOURNAL_DONE_VERSION,
  JOURNAL_PROMPT_VERSION,
  keptByCheck,
  mergeWindowItems,
  planWindows,
  readBriefAnswer,
  readCommitmentCheck,
  readJournalAnswer,
  speakerRefs,
  type DonePair,
  type JournalCommitmentDraft,
  type JournalDoneDraft,
  type JournalDraft,
  type JournalInput,
  type JournalLanguage,
} from "@sondine/core";
import {
  finishJournalRun,
  JOURNAL_MAX_FAILURES,
  journalBriefPending,
  journalBriefTargets,
  journalEpisodesBetween,
  journalFirstMs,
  journalPending,
  journalRewrites,
  journalSweep,
  journalSweepProgress,
  commitmentDoneSide,
  doneFingerprint,
  doneLineSide,
  journalDoneChecks,
  journalDoneDeclined,
  loadJournalDone,
  loadJournalItems,
  loadJournalSource,
  nextJournalBrief,
  nextJournalEpisode,
  nextJournalFallback,
  nextJournalSweepEpisode,
  noteJournalRewrite,
  publishJournalRun,
  recoverJournalRuns,
  saveJournalBriefs,
  saveJournalDoneChecks,
  skipJournalBriefs,
  setJournalSweep,
  startJournalRun,
  type BriefKeys,
  type JournalBriefInput,
  type Database,
  type JournalRange,
  type JournalSweepRow,
  type JournalWriter,
} from "@sondine/db";
import { EngineError, type TextEngine, type TextRequest, type TextResult } from "@sondine/engines";
import type { VocabularyWork } from "./vocabulary-work";

// The daily journal's work for the analysis scheduler (ADR 028): which
// episode comes next, and one episode written, by whoever the user chose:
// the model on this Mac, the same read again by their Claude, or their
// Claude. The scheduler owns admission, loading and unloading; this owns
// the requests, their answers and the publication. Never logs a word of
// what was said or written.

type Fields = Readonly<Record<string, string | number | boolean | null | undefined>>;

export type JournalUnit =
  | {
      /**
       * `vocabulary`: the episode's names that look like the user's words,
       * read by the model on this Mac before its journal (ADR 046).
       */
      readonly kind: "journal" | "vocabulary";
      readonly episodeId: number;
      /** The user asked for its day: idle and power are not waited for. */
      readonly requested: boolean;
      /**
       * Why Claude writes it again: a journal this Mac wrote in its place
       * (counted under `FALLBACK_REWRITES_PER_HOUR` when it starts), or the
       * user's sort (`sweep`, the time it started), checked before each request.
       */
      readonly rewrite?:
        | { readonly of: "fallback" }
        | { readonly of: "sweep"; readonly sweep: number };
    }
  | {
      /** The briefs of a published journal's commitments (`journal-brief/1`), after it. */
      readonly kind: "brief";
      readonly episodeId: number;
      readonly runId: number;
      readonly requested: boolean;
      /** One of the sort's conversations: read again before each request. */
      readonly rewrite?: { readonly of: "sweep"; readonly sweep: number };
    }
  | {
      /**
       * « Fait ? » (`journal-done/1`): whether what a later conversation says
       * is done keeps an open commitment, a few pairs at a time.
       */
      readonly kind: "done";
      /** The episode of the first done line, for the scheduler's status. */
      readonly episodeId: number;
      readonly pairs: readonly {
        readonly doneId: number;
        readonly itemId: number;
        /** What the pair's sides read when it was chosen: the answer is kept only while they still do. */
        readonly fingerprint: string;
        readonly pair: DonePair;
      }[];
      readonly requested: false;
      /** Asked for the user's sort: read again before each request. */
      readonly rewrite?: { readonly of: "sweep"; readonly sweep: number };
    };

/** A unit that writes a journal, or reads its names for the Vocabulary. */
export type JournalTextUnit = Extract<JournalUnit, { readonly kind: "journal" | "vocabulary" }>;

export type JournalOutcome = "published" | "discarded" | "failed" | "cancelled";

/**
 * Who a pass writes for, taken when it starts (ADR 063): this Mac or a
 * provider, which one, and the revocation it began under. Any change
 * stops the pass before its next request and before it publishes.
 */
export interface JournalSeat {
  readonly writer: JournalWriter;
  readonly provider: string | null;
  readonly generation: number;
}

export interface JournalWorkDeps {
  readonly db: Database;
  /** The model on this Mac; null while none is installed. */
  readonly device: () => TextEngine | null;
  /** The user's Claude through their CLI; null where the build has none. */
  readonly claude: () => TextEngine | null;
  /** The setting: off, nothing is written. */
  readonly enabled: () => boolean;
  /** Who writes what comes next: the user's AI provider, chosen in Settings ▸ IA, or this Mac. */
  readonly writer: () => JournalWriter;
  /**
   * Which provider writes while `writer` is `claude` (« claude », « codex »,
   * ADR 063): a pass that began with one never goes on with another.
   */
  readonly provider?: () => string;
  /** The discussion is on with Claude, the user's yes to the journal going with it still missing. */
  readonly awaitsYes?: () => boolean;
  readonly language: () => JournalLanguage;
  readonly timeZone: () => string;
  readonly log: {
    info(event: string, fields?: Fields): void;
    warn(event: string, fields?: Fields): void;
  };
  /** A journal changed: windows showing its day read it again. */
  readonly onChanged?: (episodeId: number) => void;
  /** A pass failed: its code (ADR 042). */
  readonly onFailed?: (code: string) => void;
  /** The Vocabulary's reading of names (ADR 046); none without it. */
  readonly vocabulary?: VocabularyWork;
  readonly now?: () => number;
}

/** Engine failures after which the server process is still sound. */
const keptAfterFailure: ReadonlySet<string> = new Set(["invalid_output", "rejected"]);

/** After Claude did not answer (signed out, offline, its limits), how long before it is asked again. */
export const CLAUDE_RETRY_MS = 10 * 60_000;

/** Where the sort of every commitment by Claude stands, and what it costs. */
export interface JournalSweepStatus {
  /** `waiting`: Claude does not answer, the sort waits for it. `done`: nothing is left to try. */
  readonly state: "idle" | "running" | "paused" | "waiting" | "done";
  /** Conversations it writes again, those Claude wrote, and those that failed (« Réessayer »). */
  readonly total: number;
  readonly done: number;
  readonly failed: number;
  /** Commitments of its conversations still waiting for their summary, written after them. */
  readonly briefs: number;
  /** « Fait ? » pairs about its commitments still to ask about, after the summaries. */
  readonly doneChecks: number;
  /** About how many requests to Claude, and minutes, for `total`, summaries and « Fait ? » included. */
  readonly requests: number;
  readonly minutes: number;
}

/**
 * Claude's passes on Téo's base (2026-12-03, counts only): 1.35 requests a
 * conversation for its windows, its check on one in five, 10.5 s each.
 */
const SWEEP_REQUESTS_PER_EPISODE = 1.55;
const SWEEP_SECONDS_PER_EPISODE = 10.5;
/**
 * The summaries, on the same base: 140 commitments in 491 conversations,
 * two a request, 4.6 s each with Sonnet (its 70 requests took 324 s).
 */
const SWEEP_BRIEF_REQUESTS_PER_EPISODE = 0.14;
const SWEEP_BRIEF_SECONDS_PER_EPISODE = 0.66;
/**
 * « Fait ? », at most: no done line was written on that base yet, so its
 * bound: three pairs per commitment (0.29 a conversation), eight a
 * request, 4.6 s each as a summary's.
 */
const SWEEP_DONE_REQUESTS_PER_EPISODE = 0.11;
const SWEEP_DONE_SECONDS_PER_EPISODE = 0.5;

export function sweepEstimate(episodes: number): { requests: number; minutes: number } {
  return {
    requests: Math.round(
      episodes *
        (SWEEP_REQUESTS_PER_EPISODE +
          SWEEP_BRIEF_REQUESTS_PER_EPISODE +
          SWEEP_DONE_REQUESTS_PER_EPISODE),
    ),
    minutes: Math.round(
      (episodes *
        (SWEEP_SECONDS_PER_EPISODE +
          SWEEP_BRIEF_SECONDS_PER_EPISODE +
          SWEEP_DONE_SECONDS_PER_EPISODE)) /
        60,
    ),
  };
}

/** The sort cannot start: the user's Claude is not the writer. */
export class SweepRefused extends Error {
  override readonly name = "SweepRefused";
}

/**
 * Journals this Mac wrote while Claude did not answer, written again by
 * Claude at most this many an hour once it answers: a long fallback never
 * sends hundreds of conversations at once.
 */
export const FALLBACK_REWRITES_PER_HOUR = 20;

/**
 * Whether one more rewrite fits under the cap, given those started in the
 * last hour; when not, the time it will.
 */
export function fallbackRoom(
  rewrites: readonly number[],
  nowMs: number,
): { readonly free: boolean; readonly atMs: number } {
  const kept = rewrites.filter((at) => at > nowMs - 3_600_000).toSorted((a, b) => a - b);
  const free = kept.length < FALLBACK_REWRITES_PER_HOUR;
  const oldest = kept[kept.length - FALLBACK_REWRITES_PER_HOUR] ?? nowMs;
  return { free, atMs: free ? nowMs : oldest + 3_600_000 };
}

export class JournalWork {
  private readonly now: () => number;
  /** Days the user asked for, newest request first; forgotten at restart. */
  private requested: JournalRange[] = [];
  private writing: number | null = null;
  /** Claude did not answer: not before this time again. */
  private claudePausedUntil = 0;
  /**
   * Aborted when the user takes Claude back (the discussion off, another
   * provider): every request of a pass, even one still finding the CLI.
   */
  private revocation = new AbortController();
  /** Bumped by each revocation: a pass that began before it stops. */
  private generation = 0;
  /** Who wrote when `notice` last looked. */
  private seen: JournalSeat;

  constructor(private readonly deps: JournalWorkDeps) {
    this.now = deps.now ?? Date.now;
    this.seen = this.seat();
  }

  /**
   * The engine that writes the windows now: the user's Claude when they chose
   * it in Agents and it answers; this Mac otherwise, and meanwhile (`fallback`),
   * so nothing waits on Claude.
   */
  engine(): TextEngine | null {
    if (this.deps.writer() === "device") return this.deps.device();
    const claude = this.deps.claude();
    return claude === null || this.claudePaused() ? this.deps.device() : claude;
  }

  /** Who writes the journal's text now: the user's Claude when they chose it in Agents. */
  writer(): JournalWriter {
    return this.deps.writer();
  }

  /** The discussion is on with Claude, and the journal waits for the user's yes to go with it. */
  awaitsYes(): boolean {
    return this.deps.awaitsYes?.() ?? false;
  }

  /** Who a pass begins writing for: what `notice` compares a change with. */
  private begin(): JournalSeat {
    const seat = this.seat();
    this.seen = seat;
    return seat;
  }

  /** Who writes now: the writer, its provider, the revocations so far. */
  seat(): JournalSeat {
    const writer = this.deps.writer();
    return {
      writer,
      provider: writer === "claude" ? (this.deps.provider?.() ?? "claude") : null,
      generation: this.generation,
    };
  }

  /**
   * A provider was turned on or off, or another chosen for the journal: when
   * who writes changed, nothing more goes to the one before, not even a
   * request that waits for its CLI to be found. The passes on this Mac go on.
   */
  notice(): void {
    const now = this.seat();
    if (now.writer === this.seen.writer && now.provider === this.seen.provider) return;
    this.revocation.abort();
    this.revocation = new AbortController();
    this.generation += 1;
    this.seen = this.seat();
  }

  /** This Mac writes in Claude's place: what it writes is written again by Claude later. */
  fallback(): boolean {
    return this.deps.writer() === "claude" && this.engine() === this.deps.device();
  }

  /** Whether the model on this Mac reads the names that look like the user's words (ADR 046). */
  readsVocabulary(): boolean {
    return this.deps.vocabulary !== undefined && this.deps.device() !== null;
  }

  /** Every engine the journal may hold, whoever writes now: the scheduler unloads them all. */
  engines(): TextEngine[] {
    return [this.deps.device(), this.deps.claude()].filter(
      (engine): engine is TextEngine => engine !== null,
    );
  }

  /** Which provider writes while the writer is the user's AI (« claude », « codex »). */
  provider(): string {
    return this.deps.provider?.() ?? "claude";
  }

  /** Claude did not answer lately: this Mac writes meanwhile. */
  claudePaused(): boolean {
    return this.deps.writer() === "claude" && this.now() < this.claudePausedUntil;
  }

  /**
   * When Claude is next asked: after it did not answer, or once a journal
   * this Mac wrote in its place fits under the hourly cap again; 0 while
   * nothing waits for it.
   */
  claudeRetryAt(): number {
    if (this.deps.writer() === "device" || !this.deps.enabled()) return 0;
    if (this.claudePaused()) return this.claudePausedUntil;
    const room = fallbackRoom(journalRewrites(this.deps.db, this.now()), this.now());
    return room.free || nextJournalFallback(this.deps.db, this.configKey()) === null
      ? 0
      : room.atMs;
  }

  /** At start, before any server: attempts a stopped core left are abandoned. */
  recover(): number {
    return recoverJournalRuns(this.deps.db, this.now());
  }

  /**
   * What makes a journal current: the prompt's version. Who wrote it is the
   * user's choice for what comes next, and never makes it old (a day is
   * written again on request).
   */
  configKey(): string {
    return JOURNAL_PROMPT_VERSION;
  }

  /**
   * The journal's version, and the briefs': a brief of another version or
   * writer is written again for the last 30 days; by Claude while the
   * user's sort runs, for every conversation since its first, so a summary
   * this Mac wrote there is replaced.
   */
  private briefKeys(engine: TextEngine | null = this.engine()): BriefKeys {
    const recent = this.now() - REBRIEF_DAYS * 86_400_000;
    const sweep = this.runningSweep();
    const byClaude = engine?.capabilities.locality === "provider";
    return {
      journal: this.configKey(),
      brief: briefKeyOf(engine),
      sinceMs: sweep !== null && byClaude ? Math.min(recent, sweep.fromMs) : recent,
    };
  }

  /** The user's sort, with Claude as the writer, until it finished: paused or not. */
  private openSweep(): JournalSweepRow | null {
    if (this.deps.writer() !== "claude") return null;
    const sweep = journalSweep(this.deps.db);
    return sweep === null || sweep.finishedAtMs !== null ? null : sweep;
  }

  /** The user's sort while it is worked on: open, and not paused. */
  private runningSweep(): JournalSweepRow | null {
    const sweep = this.openSweep();
    return sweep === null || sweep.paused ? null : sweep;
  }

  /**
   * The next unit and the engine for it, or null. The Vocabulary's reading
   * of an episode comes before its journal, on the model on this Mac only,
   * whoever writes the journal, and whether the journal is on: before a day
   * the user asked for, that day's episodes, then any recent one before an
   * automatic journal.
   */
  next(): { readonly unit: JournalUnit; readonly engine: TextEngine } | null {
    const journal = this.nextJournal();
    const device = this.deps.device();
    const vocabulary = this.deps.vocabulary;
    if (vocabulary !== undefined) {
      // Without the model, recent transcripts still get the rule that needs none.
      const model = device !== null;
      const episodeId =
        journal?.requested === true
          ? vocabulary.next({ model, episodeId: journal.episodeId })
          : vocabulary.next({ model });
      if (episodeId !== null && device !== null) {
        return {
          unit: { kind: "vocabulary", episodeId, requested: journal?.requested === true },
          engine: device,
        };
      }
    }
    const engine = this.engine();
    if (engine === null) return null;
    if (journal !== null) return { unit: journal, engine };
    const brief = this.nextBrief();
    if (brief !== null) return { unit: brief, engine };
    const done = this.nextDone();
    if (done !== null) return { unit: done, engine };
    // Nothing left to do: the sort, if it runs, may have just finished.
    if (this.runningSweep() !== null) this.sweepStatus();
    return null;
  }

  /** What the last look for « Fait ? » pairs found nothing for: the store as it was then. */
  private doneIdle: string | null = null;

  /**
   * Pairs whose request failed (no answer, an answer not the shape asked
   * for), by fingerprint: asked again a few times, never taken for a no.
   * Forgotten at restart.
   */
  private doneFailures = new Map<string, number>();

  /**
   * « Fait ? » pairs not asked about yet, once no journal and no brief is
   * left: open commitments of the last 30 days and what was said done since,
   * by the same person, each side as the window shows it now. A pair the
   * model answered on these same sides, or the user declined, is left out
   * before the closest are kept. Looked for again only when the journal's
   * store, the people or the day moved.
   */
  private nextDone(): JournalUnit | null {
    if (!this.deps.enabled()) return null;
    // Claude is the writer but does not answer: its « Fait ? » waits for it.
    if (this.fallback()) return null;
    const { db } = this.deps;
    const sweep = this.openSweep();
    const locality = this.engine()?.capabilities.locality ?? "none";
    // What was looked at, whoever answers now: Claude coming back, or the
    // sort paused, resumed or ended, looks again with no new journal.
    const signature = [
      doneSignature(db, this.now()),
      this.doneFailures.size,
      this.deps.writer(),
      locality,
      sweep === null ? "" : `${sweep.startedAtMs}:${sweep.paused}`,
    ].join("|");
    if (signature === this.doneIdle) return null;
    const built = this.donePairsNow(MAX_DONE_PAIRS, this.doneRange(), locality === "provider");
    if (built === null) {
      this.doneIdle = signature;
      return null;
    }
    return built;
  }

  /**
   * The open commitments « Fait ? » reads now: the last 30 days; with the
   * user's sort running, every one since its first conversation; while it
   * is paused, none of its conversations. A finished sort reaches back no
   * more.
   */
  private doneRange(): { fromMs: number; toMs: number; sweep: number | null } {
    const nowMs = this.now();
    const recent = nowMs - DONE_DAYS * 86_400_000;
    const sweep = this.openSweep();
    if (sweep === null) return { fromMs: recent, toMs: nowMs + 1, sweep: null };
    if (sweep.paused) {
      return { fromMs: Math.max(recent, sweep.startedAtMs), toMs: nowMs + 1, sweep: null };
    }
    return { fromMs: Math.min(recent, sweep.fromMs), toMs: nowMs + 1, sweep: sweep.startedAtMs };
  }

  /**
   * « Fait ? » pairs within `window` still to ask about, at most `limit`,
   * as one unit; null when none. `byProvider`: Claude asks, so a pair only
   * this Mac answered is asked again.
   */
  private donePairsNow(
    limit: number,
    window: { fromMs: number; toMs: number; sweep: number | null },
    byProvider: boolean,
  ): Extract<JournalUnit, { kind: "done" }> | null {
    // Claude's answer is offered; this Mac's is kept only: a pair it answered is asked of Claude again.
    const { db } = this.deps;
    const range = { fromMs: window.fromMs, toMs: window.toMs };
    const open = new Map(
      loadJournalItems(db, { ...range, kind: "commitment" })
        .filter((item) => item.itemId !== null && item.status === "open" && !item.stale)
        .map((item) => [item.itemId ?? 0, { item, side: commitmentDoneSide(item) }]),
    );
    const lines = new Map(
      loadJournalDone(db, range).map((line) => [line.doneId, { line, side: doneLineSide(line) }]),
    );
    const checked = journalDoneChecks(db);
    const fingerprintOf = (itemId: number, doneId: number) => {
      const promise = open.get(itemId);
      const done = lines.get(doneId);
      return promise === undefined || done === undefined
        ? null
        : doneFingerprint(promise.side, done.side);
    };
    const pairs = donePairs(
      [...open.values()].map(({ item, side }) => ({
        id: item.itemId ?? 0,
        episodeId: item.episodeId,
        startMs: item.startMs,
        doer: side.doer,
        owed: side.owed,
        words: side.words,
      })),
      [...lines.values()].map(({ line, side }) => ({
        id: line.doneId,
        episodeId: line.episodeId,
        startMs: line.startMs,
        doer: side.doer,
        owed: side.owed,
        words: side.words,
      })),
      {
        skip: (itemId, doneId) => {
          const fingerprint = fingerprintOf(itemId, doneId);
          return (
            fingerprint === null ||
            (checked.get(`${doneId}:${itemId}`)?.fingerprint === fingerprint &&
              (checked.get(`${doneId}:${itemId}`)?.byProvider === true || !byProvider)) ||
            (this.doneFailures.get(fingerprint) ?? 0) >= DONE_MAX_FAILURES ||
            journalDoneDeclined(db, itemId, doneId)
          );
        },
      },
    ).slice(0, limit);
    if (pairs.length === 0) return null;
    const day = dayIn(this.deps.timeZone());
    const built = pairs.flatMap(({ doneId, itemId }) => {
      const promise = open.get(itemId);
      const done = lines.get(doneId);
      const fingerprint = fingerprintOf(itemId, doneId);
      if (promise === undefined || done === undefined || fingerprint === null) return [];
      const pair: DonePair = {
        promise: {
          what: withRoles(promise.side.words, { x: promise.item.whoRef, y: promise.item.toRef }),
          said: promise.side.sentences,
          day: day(promise.item.startMs),
        },
        done: {
          what: withRoles(done.side.words, { x: done.line.whoRef, y: done.line.toRef }),
          said: done.side.sentences,
          day: day(done.line.startMs),
        },
      };
      return [{ doneId, itemId, fingerprint, pair }];
    });
    const first = built[0] === undefined ? undefined : lines.get(built[0].doneId);
    if (first === undefined) return null;
    // A pair about one of the sort's commitments goes as the sort's: read again before it sends.
    const ofSweep =
      window.sweep !== null &&
      built.some(
        ({ itemId }) => (open.get(itemId)?.item.startMs ?? Infinity) < (window.sweep ?? 0),
      );
    return {
      kind: "done",
      episodeId: first.line.episodeId,
      pairs: built,
      requested: false,
      ...(ofSweep && window.sweep !== null
        ? { rewrite: { of: "sweep" as const, sweep: window.sweep } }
        : {}),
    };
  }

  /**
   * The next journal whose commitments want their brief, once no journal is
   * left to write: a day the user asked for first. Written by whoever writes
   * the journal, so nothing more leaves than the user chose: the model on
   * this Mac, or their Claude.
   */
  private nextBrief(): JournalUnit | null {
    if (!this.deps.enabled()) return null;
    // Claude is the writer but does not answer: its summaries wait for it.
    // This Mac's would be hidden, and would replace Claude's in the meantime.
    if (this.fallback()) return null;
    // The sort's conversations: with its own identity; none while it is paused.
    const sweep = this.openSweep();
    const range = sweep === null ? null : { fromMs: sweep.fromMs, toMs: sweep.startedAtMs };
    const held = sweep?.paused === true;
    const next = nextJournalBrief(this.deps.db, this.briefKeys(), this.requested, {
      skip: held ? range : null,
    });
    if (next === null) return null;
    const inSweep =
      sweep !== null &&
      range !== null &&
      !held &&
      next.startedAtMs >= range.fromMs &&
      next.startedAtMs < range.toMs;
    return {
      kind: "brief",
      episodeId: next.episodeId,
      runId: next.runId,
      requested: next.requested,
      ...(inSweep ? { rewrite: { of: "sweep" as const, sweep: sweep.startedAtMs } } : {}),
    };
  }

  /**
   * The next episode to write, or null. Text leaves the Mac only for the
   * writer the user chose after being told what leaves (Settings).
   */
  private nextJournal(): JournalUnit | null {
    if (!this.deps.enabled()) return null;
    const engine = this.engine();
    if (engine === null) return null;
    const next =
      nextJournalEpisode(this.deps.db, this.configKey(), this.requested) ??
      this.nextSweep() ??
      this.nextFallback();
    // A day asked for is done once nothing in it is left; a rewrite that
    // failed stays, so the day still says so (until core restarts).
    if (next === null || !next.requested) {
      this.requested = this.requested.filter(
        (range) =>
          (range.rewriteBeforeMs !== undefined &&
            journalPending(this.deps.db, this.configKey(), range).failed > 0) ||
          journalBriefPending(this.deps.db, this.briefKeys(), range) > 0,
      );
    }
    return next === null ? null : { kind: "journal", ...next };
  }

  /**
   * A journal this Mac wrote in Claude's place, to write again now that
   * Claude answers: at most `FALLBACK_REWRITES_PER_HOUR` started, newest
   * first. Choosing one counts nothing: its pass counts when it sends.
   */
  private nextFallback(): Omit<JournalTextUnit, "kind"> | null {
    if (this.deps.writer() !== "claude" || this.fallback()) return null;
    if (!fallbackRoom(journalRewrites(this.deps.db, this.now()), this.now()).free) return null;
    const next = nextJournalFallback(this.deps.db, this.configKey());
    if (next === null) return null;
    return { episodeId: next.episodeId, requested: false, rewrite: { of: "fallback" } };
  }

  /**
   * The user's sort of every commitment by Claude, while it runs: every
   * conversation since the journal's first, written again by Claude, newest
   * first, after what the user asked for and what is new. Only Claude
   * writes it: while it does not answer, the sort waits rather than have
   * this Mac write it again.
   */
  private nextSweep(): Omit<JournalTextUnit, "kind"> | null {
    const sweep = this.runningSweep();
    if (sweep === null || this.fallback()) return null;
    const episodeId = nextJournalSweepEpisode(
      this.deps.db,
      sweep,
      this.configKey(),
      JOURNAL_MAX_FAILURES,
    );
    // After what is new, waiting for idle and power as any automatic pass: never ahead of a transcription.
    return episodeId === null
      ? null
      : { episodeId, requested: false, rewrite: { of: "sweep", sweep: sweep.startedAtMs } };
  }

  /**
   * Where the sort stands, with what it costs, measured on Téo's base. A
   * conversation counts as done only once Claude itself wrote it again;
   * those that failed are told apart, for « Réessayer ».
   */
  sweepStatus(): JournalSweepStatus {
    const { db } = this.deps;
    const sweep = journalSweep(db);
    if (sweep === null) {
      const fromMs = journalFirstMs(db);
      const episodes = fromMs === null ? 0 : journalEpisodesBetween(db, fromMs, this.now()).length;
      return {
        state: "idle",
        total: episodes,
        done: 0,
        failed: 0,
        briefs: 0,
        doneChecks: 0,
        ...sweepEstimate(episodes),
      };
    }
    const progress = journalSweepProgress(db, sweep, this.configKey(), JOURNAL_MAX_FAILURES);
    const estimate = sweepEstimate(progress.total);
    // The summaries of its conversations come after them, by Claude: one this
    // Mac wrote there still waits, however old.
    const range = { fromMs: sweep.fromMs, toMs: sweep.startedAtMs };
    const briefs = journalBriefPending(
      db,
      {
        journal: this.configKey(),
        brief: briefKeyOf(this.deps.claude() ?? this.engine()),
        sinceMs: sweep.fromMs,
      },
      range,
    );
    // Then « Fait ? » on its commitments, counted whatever may go now (a
    // pause counts them too): pairs Claude has not answered over its range.
    const recent = this.now() - DONE_DAYS * 86_400_000;
    const doneChecks =
      this.deps.writer() !== "claude" || sweep.finishedAtMs !== null
        ? 0
        : (this.donePairsNow(
            Number.POSITIVE_INFINITY,
            {
              fromMs: Math.min(recent, sweep.fromMs),
              toMs: this.now() + 1,
              sweep: sweep.startedAtMs,
            },
            true,
          )?.pairs.length ?? 0);
    const left = progress.total - progress.done - progress.failed + briefs + doneChecks;
    // Its end is kept apart from its result, which shows until « Fermer ».
    let finishedAtMs = sweep.finishedAtMs;
    if (finishedAtMs === null && !sweep.paused && left <= 0 && this.deps.writer() === "claude") {
      finishedAtMs = this.now();
      setJournalSweep(db, { ...sweep, finishedAtMs }, finishedAtMs);
    }
    const state =
      finishedAtMs !== null
        ? "done"
        : sweep.paused
          ? "paused"
          : this.fallback()
            ? "waiting"
            : "running";
    return { state, ...progress, briefs, doneChecks, ...estimate };
  }

  /**
   * Starts, pauses, resumes, retries what failed, or ends the sort: only
   * with Claude as the writer.
   */
  setSweep(action: "start" | "pause" | "resume" | "retry" | "end"): JournalSweepStatus {
    const { db } = this.deps;
    const now = this.now();
    const sweep = journalSweep(db);
    if (action === "end") setJournalSweep(db, null, now);
    else if (action === "start") {
      const fromMs = journalFirstMs(db);
      if (this.deps.writer() !== "claude") throw new SweepRefused("claude-not-chosen");
      if (fromMs !== null) {
        setJournalSweep(
          db,
          { fromMs, startedAtMs: now, paused: false, retryFromMs: now, finishedAtMs: null },
          now,
        );
      }
    } else if (sweep !== null && action === "retry") {
      if (this.deps.writer() !== "claude") throw new SweepRefused("claude-not-chosen");
      setJournalSweep(db, { ...sweep, paused: false, retryFromMs: now, finishedAtMs: null }, now);
    } else if (sweep !== null) {
      setJournalSweep(db, { ...sweep, paused: action === "pause" }, now);
    }
    // The user asked: Claude is asked again at once.
    if (action !== "pause") this.claudePausedUntil = 0;
    return this.sweepStatus();
  }

  /**
   * « Écrire maintenant » on a day; with `rewrite`, « Réécrire ce jour »:
   * what is written goes again. Asking again keeps a rewrite asked before.
   */
  request(range: JournalRange, rewrite = false): void {
    const before = this.requestedRange(range)?.rewriteBeforeMs;
    const rewriteBeforeMs = rewrite ? this.now() : before;
    const asked = rewriteBeforeMs === undefined ? range : { ...range, rewriteBeforeMs };
    this.requested = [asked, ...this.requested.filter((other) => other.fromMs !== range.fromMs)];
    // The user asked: Claude is asked again at once.
    this.claudePausedUntil = 0;
  }

  /** The day as the user asked for it, if they did: its rewrite counts in what is pending. */
  requestedRange(range: JournalRange): JournalRange | null {
    return this.requested.find((other) => other.fromMs === range.fromMs) ?? null;
  }

  isRequested(range: JournalRange): boolean {
    return this.requested.some((other) => other.fromMs === range.fromMs);
  }

  /**
   * Whether the journal reads any words of the episode: one without (no
   * words, or all of them in the time another recording of the same meeting
   * feeds, ADR 032) needs no model.
   */
  hasText(unit: JournalUnit): boolean {
    if (unit.kind !== "journal") return true;
    const source = loadJournalSource(
      this.deps.db,
      unit.episodeId,
      this.deps.timeZone(),
      this.now(),
    );
    return (source?.input.lines.length ?? 0) > 0;
  }

  /** The episode being written now, if any. */
  current(): number | null {
    return this.writing;
  }

  /**
   * The user changed who writes, or turned the journal off, during the
   * pass: not one more request goes out, and nothing it wrote is published.
   * A pass of the sort stops as well once the user paused or ended it: the
   * conversation stays for when it resumes.
   */
  private assertWriter(seat: JournalSeat, unit: JournalUnit): void {
    const now = this.seat();
    if (
      !this.deps.enabled() ||
      now.writer !== seat.writer ||
      now.provider !== seat.provider ||
      now.generation !== seat.generation
    ) {
      throw new WriterChanged();
    }
    if (unit.rewrite?.of === "sweep") {
      const sweep = journalSweep(this.deps.db);
      if (sweep === null || sweep.paused || sweep.startedAtMs !== unit.rewrite.sweep) {
        throw new SweepStopped();
      }
    }
  }

  /**
   * The user's Claude reads each of its own commitments again with the lines
   * around it: what it says is done meanwhile, already done, or heard from a
   * broadcast goes, nothing is rewritten. Lines of the journal are not checked.
   */
  private async check(
    /** The pass's own engine: the check never goes to another provider than the windows did. */
    claude: TextEngine,
    input: JournalInput,
    drafts: readonly JournalDraft[],
    seat: JournalSeat,
    unit: JournalUnit,
    runId: number,
    signal: AbortSignal,
    metrics: {
      checked: number;
      checkDropped: number;
      promptTokens: number;
      outputTokens: number;
      computeMs: number;
    },
  ): Promise<JournalDraft[]> {
    const commitments = drafts.filter(
      (draft): draft is JournalCommitmentDraft => draft.kind === "commitment",
    );
    if (commitments.length === 0) return [...drafts];
    this.assertWriter(seat, unit);
    const request = buildCommitmentCheck(input, commitments);
    const result = await generate(
      claude,
      {
        id: `journal-${runId}-check`,
        system: request.system,
        user: request.user,
        schema: request.schema,
        maxOutputTokens: request.maxOutputTokens,
      },
      signal,
    );
    metrics.promptTokens += result.metrics.promptTokens;
    metrics.outputTokens += result.metrics.outputTokens;
    metrics.computeMs += result.metrics.computeMs;
    const verdicts = result.stop === "complete" ? readCommitmentCheck(request, result.text) : null;
    if (verdicts === null) throw new JournalFailure("check-shape");
    metrics.checked += commitments.length;
    const dropped = new Set(
      commitments.filter((_, index) => !keptByCheck(verdicts[index] ?? "commitment")),
    );
    metrics.checkDropped += dropped.size;
    return drafts.filter((draft) => draft.kind !== "commitment" || !dropped.has(draft));
  }

  /**
   * The « Fait ? » requests for a few pairs, cut to the model's budget: each
   * answer is stored with what the pair's sides read, `same` to offer the
   * user, `other` never to ask again on these sides. A request that fails
   * (no answer, or not the shape asked for) is no answer: its pairs are
   * asked again a few times, never stored as a no. A cancel stores nothing.
   */
  private async runDone(
    engine: TextEngine,
    unit: Extract<JournalUnit, { kind: "done" }>,
    signal: AbortSignal,
  ): Promise<JournalOutcome> {
    if (engine !== this.engine()) return "discarded";
    const seat = this.begin();
    // Taking Claude back aborts its requests, even one finding the CLI.
    const revoked = this.revocation.signal;
    const passSignal = AbortSignal.any([signal, revoked]);
    let same = 0;
    let stored = 0;
    let failed = 0;
    const failure = (pairs: readonly { readonly fingerprint: string }[]) => {
      failed += pairs.length;
      for (const { fingerprint } of pairs) {
        this.doneFailures.set(fingerprint, (this.doneFailures.get(fingerprint) ?? 0) + 1);
      }
    };
    try {
      for (const request of buildDoneChecks(unit.pairs.map((entry) => entry.pair))) {
        passSignal.throwIfAborted();
        this.assertWriter(seat, unit);
        const entries = request.pairs.flatMap((index) => unit.pairs[index] ?? []);
        let answers: boolean[] | null = null;
        try {
          const result = await generate(
            engine,
            {
              id: `journal-done-${entries[0]?.doneId ?? 0}`,
              system: request.system,
              user: request.user,
              schema: request.schema,
              maxOutputTokens: request.maxOutputTokens,
            },
            passSignal,
          );
          answers = result.stop === "complete" ? readDoneCheck(request, result.text) : null;
        } catch (error) {
          if (passSignal.aborted || error instanceof ClaudeUnavailable) throw error;
          if (error instanceof EngineError && !keptAfterFailure.has(error.code)) {
            failure(entries);
            throw error;
          }
        }
        this.assertWriter(seat, unit);
        if (answers === null) {
          failure(entries);
          continue;
        }
        same += answers.filter(Boolean).length;
        stored += saveJournalDoneChecks(
          this.deps.db,
          entries.map((entry, index) => ({
            doneId: entry.doneId,
            itemId: entry.itemId,
            verdict: answers?.[index] === true ? "same" : "other",
            fingerprint: entry.fingerprint,
            byProvider: engine.capabilities.locality === "provider",
          })),
          this.now(),
        );
      }
      this.deps.log.info(failed > 0 ? "journal.done-failed" : "journal.done", {
        version: JOURNAL_DONE_VERSION,
        pairs: unit.pairs.length,
        same,
        stored,
        failed,
      });
      if (same > 0) this.deps.onChanged?.(unit.episodeId);
      return failed > 0 ? "failed" : "published";
    } catch (error) {
      // Paused or ended meanwhile, the sort's pairs wait for it: nothing counts as failed.
      if (
        signal.aborted ||
        revoked.aborted ||
        error instanceof WriterChanged ||
        error instanceof SweepStopped
      ) {
        return "cancelled";
      }
      if (error instanceof ClaudeUnavailable) {
        this.claudePausedUntil = this.now() + CLAUDE_RETRY_MS;
        return "cancelled";
      }
      const code = error instanceof EngineError ? (error.reason ?? error.code) : "internal";
      this.deps.log.warn("journal.done-failed", { code, pairs: unit.pairs.length });
      if (error instanceof EngineError && engine.state() !== "absent") throw error;
      return "failed";
    }
  }

  /**
   * The briefs of one published journal (`journal-brief/1`), by the engine
   * the journal is written with. A cancel stores nothing; Claude not
   * answering pauses the journal as for a pass.
   */
  private async runBrief(
    engine: TextEngine,
    unit: Extract<JournalUnit, { kind: "brief" }>,
    signal: AbortSignal,
  ): Promise<JournalOutcome> {
    if (engine !== this.engine()) return "discarded";
    this.writing = unit.episodeId;
    // Taking Claude back aborts its requests, even one finding the CLI.
    const revoked = this.revocation.signal;
    const passSignal = AbortSignal.any([signal, revoked]);
    try {
      const { outcome, counts, metrics } = await writeBriefs(
        {
          deps: this.deps,
          now: this.now,
          seat: () => this.begin(),
          assertWriter: (seat) => this.assertWriter(seat, unit),
          keys: (each) => this.briefKeys(each),
        },
        engine,
        unit,
        passSignal,
      );
      this.deps.log.info(outcome === "published" ? "journal.briefs" : "journal.briefs-discarded", {
        episodeId: unit.episodeId,
        version: JOURNAL_BRIEF_VERSION,
        ...counts,
        ...metrics,
      });
      if (outcome === "published") this.deps.onChanged?.(unit.episodeId);
      return outcome;
    } catch (error) {
      // Paused or ended meanwhile, the sort's summaries wait for it: nothing is skipped.
      if (
        signal.aborted ||
        revoked.aborted ||
        error instanceof WriterChanged ||
        error instanceof SweepStopped
      ) {
        return "cancelled";
      }
      if (error instanceof ClaudeUnavailable) {
        this.claudePausedUntil = this.now() + CLAUDE_RETRY_MS;
        this.deps.log.warn("journal.claude-unavailable", {
          episodeId: unit.episodeId,
          code: error.code,
        });
        return "cancelled";
      }
      const code = error instanceof EngineError ? (error.reason ?? error.code) : "internal";
      // Never asked again for this journal: a failure that comes back every time ends.
      const skipped = skipJournalBriefs(this.deps.db, unit.runId, this.briefKeys(engine));
      this.deps.log.warn("journal.briefs-failed", { episodeId: unit.episodeId, code, skipped });
      if (
        error instanceof EngineError &&
        !keptAfterFailure.has(error.code) &&
        engine.state() !== "absent"
      ) {
        throw error;
      }
      return "failed";
    } finally {
      this.writing = null;
    }
  }

  /**
   * Writes one episode with a loaded `engine`: every window, then one
   * publication. A signal that aborts (admission, core stopping) cancels
   * the pass, which is not a failure.
   */
  async run(engine: TextEngine, unit: JournalUnit, signal: AbortSignal): Promise<JournalOutcome> {
    if (unit.kind === "vocabulary") {
      const { vocabulary } = this.deps;
      // Only the model on this Mac reads for the Vocabulary.
      if (vocabulary === undefined || engine !== this.deps.device()) return "discarded";
      const outcome = await vocabulary.run(engine, unit.episodeId, signal);
      return outcome === "done" ? "published" : outcome;
    }
    if (unit.kind === "brief") return this.runBrief(engine, unit, signal);
    if (unit.kind === "done") return this.runDone(engine, unit, signal);
    const { db, log } = this.deps;
    // The scheduler chose the engine before admission: the user may have
    // chosen another writer since. Nothing goes to an engine they left.
    if (engine !== this.engine()) return "discarded";
    const nowMs = this.now();
    const source = loadJournalSource(db, unit.episodeId, this.deps.timeZone(), nowMs);
    if (source === null) return "discarded";
    const refs = speakerRefs(source.input.speakers);
    const runId = startJournalRun(db, {
      episodeId: unit.episodeId,
      asrRunId: source.asrRunId,
      inputHash: source.inputHash,
      configKey: this.configKey(),
      engineId: engine.manifest.id,
      modelSha256: modelOf(engine),
      speakerRefs: Object.fromEntries([...refs.entries()].map(([label, ref]) => [ref, label])),
      nowMs,
    });
    this.writing = unit.episodeId;
    const language = this.deps.language();
    const seat = this.begin();
    const writer = seat.writer;
    // This Mac in Claude's place: written again by Claude once it answers.
    const fallback = writer === "claude" && engine === this.deps.device();
    // Taking Claude back aborts every request of the pass, even one finding the CLI.
    const revoked = this.revocation.signal;
    const passSignal = AbortSignal.any([signal, revoked]);
    // A rewrite of what this Mac wrote counts under the hourly cap once it is about to send.
    if (unit.rewrite?.of === "fallback" && !fallback) noteJournalRewrite(db, nowMs);
    const metrics = {
      writer,
      fallback,
      windows: 0,
      promptTokens: 0,
      outputTokens: 0,
      computeMs: 0,
      dropped: 0,
      setAside: 0,
      checked: 0,
      checkDropped: 0,
    };
    try {
      const perWindow: JournalDraft[][] = [];
      const doneWindows: JournalDoneDraft[][] = [];
      for (const window of planWindows(source.input.lines)) {
        passSignal.throwIfAborted();
        this.assertWriter(seat, unit);
        const request = buildJournalRequest(source.input, window, language);
        const result = await generate(
          engine,
          {
            id: `journal-${runId}-${window.index}`,
            system: request.system,
            user: request.user,
            schema: request.schema,
            maxOutputTokens: request.maxOutputTokens,
          },
          passSignal,
        );
        metrics.windows += 1;
        metrics.promptTokens += result.metrics.promptTokens;
        metrics.outputTokens += result.metrics.outputTokens;
        metrics.computeMs += result.metrics.computeMs;
        if (result.stop === "length") throw new JournalFailure("output-limit");
        const answer = readJournalAnswer(request, result.text);
        if (!answer.ok) throw new JournalFailure(answer.error);
        metrics.dropped += Object.values(answer.dropped).reduce((sum, n) => sum + (n ?? 0), 0);
        metrics.setAside += Object.values(answer.setAside).reduce((sum, n) => sum + (n ?? 0), 0);
        perWindow.push([...answer.items]);
        doneWindows.push([...answer.done]);
      }
      // Claude's check reads Claude's commitments; this Mac's stay as written.
      const drafts =
        writer === "claude" && !fallback
          ? await this.check(
              engine,
              source.input,
              mergeWindowItems(perWindow),
              seat,
              unit,
              runId,
              passSignal,
              metrics,
            )
          : mergeWindowItems(perWindow);
      this.assertWriter(seat, unit);
      const items = drafts.map((item) => ({
        kind: item.kind,
        text: item.text,
        whoRef: item.kind === "commitment" ? item.who : null,
        toRef: item.kind === "commitment" ? item.to : null,
        due: item.kind === "commitment" ? item.due : null,
        dueText: item.kind === "commitment" ? item.dueText : null,
        segmentIds: item.segmentIds,
      }));
      const published = publishJournalRun(db, {
        runId,
        items,
        done: mergeWindowDone(doneWindows).map((line) => ({
          text: line.text,
          whoRef: line.who,
          toRef: line.to,
          segmentIds: line.segmentIds,
        })),
        metrics: { ...metrics, language },
        timeZone: this.deps.timeZone(),
        nowMs: this.now(),
      });
      if (!published.published) {
        // What it read changed or went: the queue looks at the episode again.
        // Counted as a failure, so a refusal that comes back every time ends.
        finishJournalRun(db, runId, {
          status: "failed",
          errorCode: published.reason,
          metrics,
          nowMs: this.now(),
        });
        log.info("journal.discarded", { episodeId: unit.episodeId, reason: published.reason });
        return "discarded";
      }
      log.info("journal.published", {
        episodeId: unit.episodeId,
        items: published.items,
        ...metrics,
      });
      this.deps.onChanged?.(unit.episodeId);
      return "published";
    } catch (error) {
      if (signal.aborted) {
        finishJournalRun(db, runId, {
          status: "cancelled",
          errorCode: "cancelled",
          metrics,
          nowMs: this.now(),
        });
        return "cancelled";
      }
      // The user chose another writer meanwhile, or took Claude back: the next pass is theirs.
      if (error instanceof WriterChanged || revoked.aborted) {
        finishJournalRun(db, runId, {
          status: "cancelled",
          errorCode: "writer-changed",
          metrics,
          nowMs: this.now(),
        });
        return "cancelled";
      }
      // The user paused or ended the sort: the conversation waits for it.
      if (error instanceof SweepStopped) {
        finishJournalRun(db, runId, {
          status: "cancelled",
          errorCode: "sweep-paused",
          metrics,
          nowMs: this.now(),
        });
        return "cancelled";
      }
      // Claude did not answer: not this transcript's failure; the journal waits.
      if (error instanceof ClaudeUnavailable) {
        this.claudePausedUntil = this.now() + CLAUDE_RETRY_MS;
        finishJournalRun(db, runId, {
          status: "cancelled",
          errorCode: error.code,
          metrics,
          nowMs: this.now(),
        });
        log.warn("journal.claude-unavailable", { episodeId: unit.episodeId, code: error.code });
        return "cancelled";
      }
      // A fixed code, never the engine's message (it may quote what it read).
      const code =
        error instanceof JournalFailure
          ? error.code
          : error instanceof EngineError
            ? (error.reason ?? error.code)
            : "internal";
      finishJournalRun(db, runId, {
        status: "failed",
        errorCode: code,
        metrics,
        nowMs: this.now(),
      });
      log.warn("journal.failed", { episodeId: unit.episodeId, code });
      this.deps.onFailed?.(code);
      if (
        error instanceof EngineError &&
        !keptAfterFailure.has(error.code) &&
        engine.state() !== "absent"
      ) {
        throw error;
      }
      return "failed";
    } finally {
      this.writing = null;
    }
  }
}

/** How far back « Fait ? » looks for open commitments. */
const DONE_DAYS = 30;
/** Failed requests on the same sides before a pair is no longer asked about, until restart. */
const DONE_MAX_FAILURES = 3;

/** What « Fait ? » pairs depend on: the journal's store, and the day (old ones leave the window). */
export function doneSignature(db: Database, nowMs: number): string {
  const row = db
    .statement(
      `SELECT (SELECT max(id) FROM journal_done) AS done, (SELECT max(id) FROM journal_items) AS items,
         (SELECT count(*) || ':' || coalesce(max(made_at_ms), 0) FROM journal_done_checks) AS checks,
         (SELECT count(*) || ':' || coalesce(max(updated_at_ms), 0) FROM journal_marks) AS marks,
         (SELECT count(*) || ':' || coalesce(max(id), 0) FROM journal_done_declines) AS declines,
         (SELECT count(*) || ':' || coalesce(max(id), 0) || ':' || count(revoked_at_ms)
            FROM user_assertions) AS assertions,
         (SELECT count(*) || ':' || coalesce(max(updated_at_ms), 0) FROM people) AS people,
         -- Reading again replaces the row: its time and id say so, its count does not.
         (SELECT count(*) || ':' || coalesce(max(id), 0) || ':' || coalesce(max(created_at_ms), 0)
            FROM voice_reads) AS voices,
         (SELECT count(*) FROM journal_runs WHERE stale = 1) AS stale`,
    )
    .get();
  // Who a voice is (named, unnamed, recognized) changes the pairs: so does a stale journal.
  return ["done", "items", "checks", "marks", "declines", "assertions", "people", "voices", "stale"]
    .map((name) => String(row?.[name]))
    .concat(String(Math.floor(nowMs / 86_400_000)))
    .join("|");
}

/** `YYYY-MM-DD` in the Mac's time zone. */
function dayIn(timeZone: string): (ms: number) => string {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return (ms) => format.format(ms);
}

/** How far back a brief of another version or writer is written again. */
const REBRIEF_DAYS = 30;

/**
 * A brief's key: its version and who wrote it (`device`, this Mac; `provider`,
 * the user's Claude). Only a provider's brief is shown; a brief written by
 * another than the journal's engine now is written again.
 */
export function briefKeyOf(engine: TextEngine | null): string {
  return `${JOURNAL_BRIEF_VERSION}|${engine?.capabilities.locality ?? "device"}`;
}

/** Briefs refused, by reason, and their outcomes: the logs' counts, never a word. */
type BriefCounts = Record<string, number>;

/**
 * The briefs of one published journal's commitments: one request per few
 * commitments, then one transaction. A brief that says what its lines do
 * not hold is refused, and the commitment keeps its title; an answer not
 * the shape asked for leaves them as they are, once (`failed`), never
 * asked again until the journal is written again.
 */
async function writeBriefs(
  work: {
    readonly deps: JournalWorkDeps;
    readonly now: () => number;
    readonly seat: () => JournalSeat;
    readonly assertWriter: (seat: JournalSeat) => void;
    readonly keys: (engine: TextEngine) => BriefKeys;
  },
  engine: TextEngine,
  unit: Extract<JournalUnit, { kind: "brief" }>,
  signal: AbortSignal,
): Promise<{ outcome: JournalOutcome; counts: BriefCounts; metrics: BriefMetrics }> {
  const { db } = work.deps;
  const counts: BriefCounts = {};
  const metrics: BriefMetrics = { requests: 0, promptTokens: 0, outputTokens: 0, computeMs: 0 };
  // A unit of the sort that was paused since it was chosen reads nothing.
  work.assertWriter(work.seat());
  const keys = work.keys(engine);
  const read = journalBriefTargets(db, unit.runId, keys);
  const source = loadJournalSource(db, unit.episodeId, work.deps.timeZone(), work.now());
  if (read === null || source === null) return { outcome: "discarded", counts, metrics };
  if (source.inputHash !== read.inputHash || read.targets.length === 0) {
    // What the journal read changed without making it stale (a person's
    // words): its briefs would rest on other lines. The titles stay.
    counts["skipped"] = skipJournalBriefs(db, unit.runId, keys);
    return { outcome: "discarded", counts, metrics };
  }
  const seat = work.seat();
  const requests = buildBriefRequests(
    source.input,
    read.targets.map((target) => ({
      itemId: target.itemId,
      text: target.text,
      who: target.whoRef,
      to: target.toRef,
      segmentIds: target.segmentIds,
    })),
    work.deps.language(),
  );
  const briefs: JournalBriefInput[] = [];
  const asked = new Set<number>();
  for (const [index, request] of requests.entries()) {
    signal.throwIfAborted();
    work.assertWriter(seat);
    const result = await generate(
      engine,
      {
        id: `journal-${unit.runId}-brief-${index}`,
        system: request.system,
        user: request.user,
        schema: request.schema,
        maxOutputTokens: request.maxOutputTokens,
      },
      signal,
    );
    metrics.requests += 1;
    metrics.promptTokens += result.metrics.promptTokens;
    metrics.outputTokens += result.metrics.outputTokens;
    metrics.computeMs += result.metrics.computeMs;
    // Facts held, the words free to say it (Téo, 2026-12-03): on this Mac the
    // brief is kept but not shown until it measures reliable; Claude's shows.
    const answer =
      result.stop === "complete" ? readBriefAnswer(request, result.text, "facts") : null;
    for (const target of request.targets) asked.add(target.itemId);
    if (answer === null || !answer.ok) {
      for (const target of request.targets)
        briefs.push({ itemId: target.itemId, status: "failed" });
      counts["failed"] = (counts["failed"] ?? 0) + request.targets.length;
      continue;
    }
    for (const brief of answer.briefs) {
      const key = brief.outcome === "refused" ? `refused-${brief.reason}` : brief.outcome;
      counts[key] = (counts[key] ?? 0) + 1;
      if (brief.outcome === "written" && brief.contextDropped !== undefined) {
        const dropped = `context-dropped-${brief.contextDropped}`;
        counts[dropped] = (counts[dropped] ?? 0) + 1;
      }
      briefs.push(
        brief.outcome === "written"
          ? {
              itemId: brief.itemId,
              status: "written",
              title: brief.title,
              context: brief.context,
              segmentIds: brief.segmentIds,
            }
          : brief.outcome === "unsaid"
            ? { itemId: brief.itemId, status: "unsaid", segmentIds: brief.segmentIds }
            : { itemId: brief.itemId, status: "refused" },
      );
    }
  }
  // A commitment whose citations were not in the transcript read is left as it is.
  for (const target of read.targets) {
    if (!asked.has(target.itemId)) briefs.push({ itemId: target.itemId, status: "failed" });
  }
  work.assertWriter(seat);
  const saved = saveJournalBriefs(db, {
    runId: unit.runId,
    keys,
    briefs,
    timeZone: work.deps.timeZone(),
    nowMs: work.now(),
  });
  if (!saved.saved && saved.reason !== "run_missing") {
    counts["skipped"] = skipJournalBriefs(db, unit.runId, keys);
  }
  return { outcome: saved.saved ? "published" : "discarded", counts, metrics };
}

interface BriefMetrics {
  requests: number;
  promptTokens: number;
  outputTokens: number;
  computeMs: number;
}

const modelOf = (engine: TextEngine) =>
  engine.manifest.artifacts
    .map((artifact) => `${artifact.artifactId}@${artifact.version}`)
    .join(",");

/**
 * One request; the user's Claude not answering (not installed, signed out,
 * offline, its limits) is told apart from an answer that is wrong.
 */
async function generate(
  engine: TextEngine,
  request: TextRequest,
  signal: AbortSignal,
): Promise<TextResult> {
  try {
    return await engine.generate(request, { signal });
  } catch (error) {
    if (
      engine.capabilities.locality === "provider" &&
      error instanceof EngineError &&
      error.code !== "invalid_output" &&
      !signal.aborted
    ) {
      throw new ClaudeUnavailable(`claude-${error.reason ?? error.code}`);
    }
    throw error;
  }
}

/** The user chose another writer during a pass. */
class WriterChanged extends Error {
  override readonly name = "WriterChanged";
}

/** The user paused or ended the sort during one of its passes. */
class SweepStopped extends Error {
  override readonly name = "SweepStopped";
}

/** The user's Claude did not answer: a fixed code, never its words. */
class ClaudeUnavailable extends Error {
  override readonly name = "ClaudeUnavailable";
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

/** A pass that cannot publish: the answer was cut or not the shape asked for. */
class JournalFailure extends Error {
  override readonly name = "JournalFailure";
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}
