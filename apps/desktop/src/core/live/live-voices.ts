import { EngineError, type Heard, type LiveDiarizer } from "@sondine/engines";
import type { ReadTrackAudio } from "../audio/track-audio";
import { LiveTurns, quietestMoment, type StreamTurn } from "./live-turns";

// Who is speaking in the near-live text (ADR 068): the finished and open
// speech of an open conversation goes to the live diarizer as it is imported,
// and comes back as turns with the conversation's own voice numbers. It runs
// in a loop of its own, so a worker that is slow, hung or dead never holds
// back a sentence: the transcriber asks `stateOf` and reads on without voices.
//
// A number names one voice of a conversation and is never given again. The
// diarizer forgets everyone when its worker ends (on battery, hot, a deletion,
// a crash): the next stream first hears the last minutes again, and a voice
// keeps its number only where it clearly covers that number's turns; any
// other gets a new one. What is kept here is who spoke when, as the published
// text says it: no audio past the last seconds, no voice print, ever.

/** Speech the diarizer may hear: `to` grows with each commit until `done`. */
export interface VoicedExtent {
  readonly trackRunId: number;
  readonly from: number;
  readonly to: number;
  /** Nothing will follow it: the sentence ended and its samples are imported. */
  readonly done: boolean;
  /** When `from` was said. */
  readonly startMs: number;
}

export interface VoicesTarget {
  readonly episodeId: number;
  /** In the order they were said. */
  readonly extents: readonly VoicedExtent[];
}

/** A turn read from the diarizer, in its run's samples, by the conversation's number. */
export interface VoicedTurn {
  readonly trackRunId: number;
  readonly from: number;
  readonly to: number;
  readonly voice: number;
}

/** `heard`: its turns are known. `pending`: about to be. `none`: read it without voices. */
export type VoiceState = "heard" | "pending" | "none";

export interface LiveVoicesTiming {
  /** What a new stream hears again to know the voices. */
  readonly replayMs: number;
  /** Speech older than this is not caught up: it stays without voices. */
  readonly catchUpMs: number;
  /** How long a finished sentence waits for its voices. */
  readonly waitMs: number;
  /** The worker exits this long after the last open conversation. */
  readonly idleMs: number;
  /** Pauses after a failure, longer each time. */
  readonly backoffMs: readonly number[];
}

export const defaultVoicesTiming: LiveVoicesTiming = {
  replayMs: 5 * 60_000,
  catchUpMs: 30 * 60_000,
  waitMs: 4_000,
  idleMs: 60_000,
  backoffMs: [5_000, 30_000, 120_000, 600_000],
};

type Fields = Readonly<Record<string, string | number | boolean | null | undefined>>;

export interface LiveVoicesDeps {
  /** Null while its model or its worker is missing. */
  readonly diarizer: () => LiveDiarizer | null;
  readonly readAudio: () => ReadTrackAudio | null;
  /** A dictation is being read: no new piece goes meanwhile. */
  readonly busy: () => boolean;
  /** New turns, or a sentence heard to its end. */
  readonly onHeard: () => void;
  /** The turns of the conversation's published live text, for what an earlier core numbered. */
  readonly published: (episodeId: number) => readonly VoicedTurn[];
  readonly log: {
    info(event: string, fields?: Fields): void;
    warn(event: string, fields?: Fields): void;
  };
  readonly now?: () => number;
  readonly timing?: Partial<LiveVoicesTiming>;
}

const RATE = 16_000;
/** The spool's commits are 2 s: a backlog goes in the same pieces, so others get their turn. */
const PIECE = 2 * RATE;
/** Quiet that settles the end of a sentence at once: the diarizer trails by 1.8 s at most. */
const FLUSH = 2 * RATE;
/** The quiet looked for in the last seconds, and the loudest it may be made. */
const QUIET = RATE / 20;
const QUIET_MAX = 400;
/** Read on both sides of a turn. */
const PAD = Math.round(0.15 * RATE);
/** What `quietest` may look back at. */
const RECENT = 4 * RATE;
/** What is left of a turn once speech around it went: shorter, it goes too. */
const MIN_TURN = Math.round(0.2 * RATE);
const BUSY_RETRY_MS = 200;
/** A worker that failed this long ago starts its pauses afresh. */
const FORGIVE_MS = 10 * 60_000;

/** A stretch of a run's samples. */
export interface Span {
  readonly from: number;
  readonly to: number;
}
type Spans = Map<number, Span[]>;

/** A stretch of the stream and where it was recorded; null is silence added here. */
interface Piece {
  readonly at: number;
  samples: number;
  readonly source: { readonly trackRunId: number; readonly from: number } | null;
  readonly replay: boolean;
}

interface Stream {
  readonly id: string;
  readonly turns: LiveTurns;
  readonly pieces: Piece[];
  /** Given to the diarizer, or known before it: never given (again) as new speech. */
  readonly taken: Spans;
  /** Said before this, and not known: left without voices. */
  readonly sinceMs: number;
  readonly names: Map<number, number>;
  /** Heard again first; null once the voices are matched. */
  replay: Part[] | null;
  readonly replayed: VoicedTurn[];
  samples: number;
  /** The last samples, for `quietest`. */
  recent: Int16Array;
  /** The first piece not settled to its end. */
  settledPiece: number;
}

interface Part extends Span {
  readonly trackRunId: number;
}

interface Conversation {
  turns: VoicedTurn[];
  /** Settled: what was said there is in `turns`, or nobody spoke. */
  readonly covered: Spans;
  /** The highest number given. */
  last: number;
  stream: Stream | null;
}

export class LiveVoices {
  private readonly timing: LiveVoicesTiming;
  private readonly now: () => number;
  private readonly conversations = new Map<number, Conversation>();
  private targets: readonly VoicesTarget[] = [];
  /** When each finished sentence was first asked for. */
  private readonly asked = new Map<string, number>();
  private loop: Promise<void> | null = null;
  private stopped = false;
  private wakeUp: (() => void) | null = null;
  private streams = 0;
  private failures = 0;
  private failedAt = Number.NEGATIVE_INFINITY;
  private retryAt = 0;
  private lastTargetAt = 0;
  private running = false;
  private readonly deps: LiveVoicesDeps;

  constructor(deps: LiveVoicesDeps) {
    this.deps = deps;
    this.timing = { ...defaultVoicesTiming, ...deps.timing };
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    this.loop ??= this.run().catch((error: unknown) => {
      this.deps.log.warn("live.voices-loop-failed", { name: nameOf(error) });
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.rest();
    this.wakeUp?.();
    await this.loop;
    await this.deps.diarizer()?.stop();
  }

  /**
   * One conversation as it is now, before its turns are asked for: what was
   * heard outside the speech it still has goes, and one not known yet takes
   * the turns its published text holds.
   */
  know(target: VoicesTarget): void {
    if (this.deps.diarizer() !== null) keepWithin(this.conversation(target), target.extents);
  }

  /** The open conversations to hear, newest first; what is known of others goes. */
  follow(targets: readonly VoicesTarget[]): void {
    this.targets = targets;
    const wanted = new Set(targets.map((target) => target.episodeId));
    for (const episodeId of this.conversations.keys()) {
      if (!wanted.has(episodeId)) this.drop(episodeId);
    }
    if (targets.length > 0) this.lastTargetAt = this.now();
    this.wakeUp?.();
  }

  /**
   * Something was deleted: the worker ends now, with every voice it knew, and
   * nothing heard is kept here. What the published text still says of who
   * spoke is read again from there.
   */
  deleted(): void {
    this.rest();
    this.conversations.clear();
  }

  /**
   * Live text may not run: the worker ends now, and every voice it knew with
   * it. The numbers stay with the turns.
   */
  rest(): void {
    this.targets = [];
    for (const conversation of this.conversations.values()) conversation.stream = null;
    this.asked.clear();
    this.end();
  }

  /** The conversation is over: nothing of it is kept. */
  drop(episodeId: number): void {
    const conversation = this.conversations.get(episodeId);
    this.targets = this.targets.filter((target) => target.episodeId !== episodeId);
    if (conversation === undefined) return;
    this.conversations.delete(episodeId);
    const { stream } = conversation;
    // What it is still reading is nobody's.
    conversation.stream = null;
    if (stream !== null) this.deps.diarizer()?.forget(stream.id);
  }

  turns(episodeId: number): readonly VoicedTurn[] {
    return this.conversations.get(episodeId)?.turns ?? [];
  }

  /** Whether a run is one whose voices are told apart. */
  hears(episodeId: number, trackRunId: number): boolean {
    const target = this.targets.find((each) => each.episodeId === episodeId);
    return target?.extents.some((extent) => extent.trackRunId === trackRunId) ?? false;
  }

  /** Who is being heard now in a run, if one voice only and already numbered. */
  speaking(episodeId: number, trackRunId: number): number | null {
    const stream = this.conversations.get(episodeId)?.stream ?? null;
    if (stream === null || stream.replay !== null) return null;
    const open = stream.turns.open();
    const turn = open[0];
    if (turn === undefined || open.length > 1) return null;
    const here = this.located(stream, turn).some((part) => part.trackRunId === trackRunId);
    return here ? (stream.names.get(turn.voice) ?? null) : null;
  }

  /** What is known of a finished stretch of speech said at `startMs`. */
  stateOf(episodeId: number, key: string, part: Part, startMs: number): VoiceState {
    const conversation = this.conversations.get(episodeId);
    if (conversation !== undefined && subtract(part, conversation.covered).length === 0) {
      this.asked.delete(key);
      return "heard";
    }
    const now = this.now();
    if (!this.able() || startMs < now - this.timing.catchUpMs) return "none";
    const since = this.asked.get(key) ?? now;
    this.asked.set(key, since);
    return now - since < this.timing.waitMs ? "pending" : "none";
  }

  /** One piece of work, as the loop does it; false when there is none. For tests. */
  async stepOnce(): Promise<boolean> {
    if (!this.able()) return false;
    for (const target of this.targets) {
      // oxlint-disable-next-line no-await-in-loop -- one piece at a time
      if (await this.step(target)) return true;
    }
    return false;
  }

  private able(): boolean {
    return this.now() >= this.retryAt && this.deps.diarizer() !== null;
  }

  private async run(): Promise<void> {
    while (!this.stopped) {
      if (this.deps.busy()) {
        // oxlint-disable-next-line no-await-in-loop -- a dictation first
        await this.sleep(BUSY_RETRY_MS);
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- one piece at a time
      if (await this.stepOnce()) continue;
      if (this.running && this.now() - this.lastTargetAt >= this.timing.idleMs) this.end();
      // oxlint-disable-next-line no-await-in-loop -- until the next commit
      await this.sleep(Math.max(1_000, Math.min(this.timing.idleMs, 10_000)));
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.wakeUp = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wakeUp = done;
    });
  }

  private end(): void {
    if (!this.running) return;
    this.running = false;
    void this.deps.diarizer()?.stop();
  }

  private async step(target: VoicesTarget): Promise<boolean> {
    const conversation = this.conversation(target);
    conversation.stream ??= this.open(conversation, target);
    const { stream } = conversation;
    if (stream === null) return false;
    const next = this.next(stream, target);
    if (next === null) return false;
    if (next === "matched") {
      this.match(conversation, stream);
      return true;
    }
    const samples =
      next === "flush"
        ? roomQuiet(stream.recent)
        : this.deps.readAudio()?.({
            trackRunId: next.trackRunId,
            sampleStart: next.from,
            sampleEnd: next.to,
          }).samples;
    const diarizer = this.deps.diarizer();
    if (samples === undefined || diarizer === null) return false;
    this.place(stream, next === "flush" ? null : next, samples);
    this.running = true;
    let heard: Heard;
    try {
      heard = await diarizer.push(stream.id, samples);
    } catch (error) {
      // Stopped, dropped or deleted meanwhile: nothing went wrong.
      if (conversation.stream === stream) await this.failed(error, diarizer);
      return true;
    }
    if (conversation.stream === stream) this.take(conversation, stream, heard);
    return true;
  }

  private conversation(target: VoicesTarget): Conversation {
    const known = this.conversations.get(target.episodeId);
    if (known !== undefined) return known;
    const turns = [...this.deps.published(target.episodeId)];
    const conversation: Conversation = {
      turns,
      covered: new Map(),
      last: Math.max(0, ...turns.map((turn) => turn.voice)),
      stream: null,
    };
    // Published before: heard as far as the last turn of each stretch goes, or
    // to its end when what is left is no more than its roll.
    for (const extent of target.extents) {
      const ends = turns.filter((turn) => common(extent, turn) > 0).map((turn) => turn.to);
      if (ends.length === 0) continue;
      const end = Math.min(extent.to, Math.max(...ends));
      add(conversation.covered, extent.trackRunId, {
        from: extent.from,
        to: extent.done && extent.to - end < PIECE ? extent.to : end,
      });
    }
    this.conversations.set(target.episodeId, conversation);
    return conversation;
  }

  /** A stream for what is not known yet, which first hears again the minutes before it. */
  private open(conversation: Conversation, target: VoicesTarget): Stream | null {
    const sinceMs = this.now() - this.timing.catchUpMs;
    const missing = target.extents.flatMap((extent, index) =>
      subtract(extent, conversation.covered)
        .filter((part) => msAt(extent, part.from) >= sinceMs)
        .map((part) => ({ index, part })),
    )[0];
    if (missing === undefined) return null;
    const replay: Part[] = [];
    let left = Math.round((this.timing.replayMs * RATE) / 1000);
    for (const extent of target.extents.slice(0, missing.index + 1).toReversed()) {
      const known = intersect(extent, conversation.covered);
      for (const part of known.toReversed()) {
        const from = Math.max(part.from, part.to - left);
        if (left <= 0 || conversation.turns.length === 0) break;
        left -= part.to - from;
        replay.unshift({ trackRunId: part.trackRunId, from, to: part.to });
      }
    }
    this.streams += 1;
    const stream: Stream = {
      id: `s${this.streams}`,
      turns: new LiveTurns((from, to) => quietest(stream, from, to)),
      pieces: [],
      taken: new Map([...conversation.covered].map(([run, spans]) => [run, [...spans]])),
      sinceMs,
      names: new Map(),
      replay: replay.length === 0 ? null : replay,
      replayed: [],
      samples: 0,
      recent: new Int16Array(0),
      settledPiece: 0,
    };
    this.deps.log.info("live.voices-started", {
      episodeId: target.episodeId,
      replaySeconds: Math.round(replay.reduce((sum, part) => sum + part.to - part.from, 0) / RATE),
      voices: conversation.last,
    });
    return stream;
  }

  private next(stream: Stream, target: VoicesTarget): Part | "flush" | "matched" | null {
    const last = stream.pieces.at(-1);
    const after = (part: Part) =>
      last !== undefined &&
      last.source !== null &&
      last.source.trackRunId === part.trackRunId &&
      last.source.from + last.samples === part.from;
    const speech = last !== undefined && last.source !== null;
    if (stream.replay !== null) {
      const part = stream.replay[0];
      if (part === undefined) return speech ? "flush" : "matched";
      if (speech && !after(part)) return "flush";
      const to = Math.min(part.to, part.from + PIECE);
      if (to === part.to) stream.replay.shift();
      else stream.replay[0] = { ...part, from: to };
      return { ...part, to };
    }
    let ended = true;
    for (const extent of target.extents) {
      for (const part of subtract(extent, stream.taken)) {
        if (msAt(extent, part.from) < stream.sinceMs) continue;
        if (speech && !after(part)) return "flush";
        return { ...part, to: Math.min(part.to, part.from + PIECE) };
      }
      const here = speech && last.source?.trackRunId === extent.trackRunId;
      const end = here && last.source !== null ? last.source.from + last.samples : -1;
      if (!extent.done && end >= extent.from && end <= extent.to) ended = false;
    }
    return speech && ended ? "flush" : null;
  }

  /** Writes down where a piece of the stream comes from, before it goes. */
  private place(stream: Stream, part: Part | null, samples: Int16Array): void {
    const last = stream.pieces.at(-1);
    const replay = stream.replay !== null;
    if (
      part !== null &&
      last?.source?.trackRunId === part.trackRunId &&
      last.source.from + last.samples === part.from
    ) {
      last.samples += samples.length;
    } else {
      stream.pieces.push({
        at: stream.samples,
        samples: samples.length,
        source: part === null ? null : { trackRunId: part.trackRunId, from: part.from },
        replay,
      });
    }
    if (part === null) stream.turns.pause(stream.samples / RATE);
    if (part !== null && !replay) add(stream.taken, part.trackRunId, part);
    stream.samples += samples.length;
    const kept = new Int16Array(Math.min(RECENT, stream.recent.length + samples.length));
    const old = Math.max(0, kept.length - samples.length);
    kept.set(stream.recent.subarray(stream.recent.length - old), 0);
    kept.set(samples.subarray(samples.length - (kept.length - old)), old);
    stream.recent = kept;
  }

  private take(conversation: Conversation, stream: Stream, heard: Heard): void {
    let news = false;
    for (const turn of stream.turns.hear(heard)) {
      for (const part of this.located(stream, turn)) {
        if (part.replay) {
          stream.replayed.push({ ...part, voice: turn.voice });
          continue;
        }
        let voice = stream.names.get(turn.voice);
        if (voice === undefined) {
          conversation.last += 1;
          voice = conversation.last;
          stream.names.set(turn.voice, voice);
        }
        conversation.turns.push({
          trackRunId: part.trackRunId,
          from: part.from,
          to: part.to,
          voice,
        });
        news = true;
      }
    }
    const settled = Math.min(stream.samples, Math.floor(heard.settled * RATE));
    for (let index = stream.settledPiece; index < stream.pieces.length; index += 1) {
      const piece = stream.pieces[index];
      if (piece === undefined || piece.at >= settled) break;
      const samples = Math.min(piece.samples, settled - piece.at);
      if (piece.source !== null && !piece.replay) {
        const { trackRunId, from } = piece.source;
        add(conversation.covered, trackRunId, { from, to: from + samples });
      }
      if (samples < piece.samples || index === stream.pieces.length - 1) break;
      stream.settledPiece = index + 1;
      if (piece.source !== null && !piece.replay) news = true;
    }
    if (news) this.deps.onHeard();
  }

  /** Where a turn of the stream was recorded, padded, within what the diarizer was given. */
  private located(stream: Stream, turn: StreamTurn): (Part & { readonly replay: boolean })[] {
    const from = Math.round(turn.start * RATE);
    const to = Math.round(turn.end * RATE);
    return stream.pieces.flatMap((piece) => {
      if (piece.source === null || from >= piece.at + piece.samples || to <= piece.at) return [];
      const start = Math.max(piece.at, from - PAD) - piece.at + piece.source.from;
      const end = Math.min(piece.at + piece.samples, to + PAD) - piece.at + piece.source.from;
      return [{ trackRunId: piece.source.trackRunId, from: start, to: end, replay: piece.replay }];
    });
  }

  /** Which of the conversation's numbers each voice heard again is. */
  private match(conversation: Conversation, stream: Stream): void {
    stream.replay = null;
    for (const [voice, number] of matchVoices(
      stream.replayed,
      conversation.turns,
      stream.pieces.flatMap(({ source, samples }) =>
        source === null ? [] : [{ ...source, to: source.from + samples }],
      ),
    )) {
      stream.names.set(voice, number);
    }
    this.deps.log.info("live.voices-matched", {
      heard: new Set(stream.replayed.map((turn) => turn.voice)).size,
      matched: stream.names.size,
    });
    stream.replayed.length = 0;
  }

  private async failed(error: unknown, diarizer: LiveDiarizer): Promise<void> {
    for (const conversation of this.conversations.values()) conversation.stream = null;
    const code = error instanceof EngineError ? error.code : nameOf(error);
    this.running = false;
    await diarizer.stop();
    const now = this.now();
    if (now - this.failedAt > FORGIVE_MS) this.failures = 0;
    const pause = this.timing.backoffMs[this.failures] ?? this.timing.backoffMs.at(-1) ?? 0;
    this.failures += 1;
    this.failedAt = now;
    this.retryAt = now + pause;
    this.deps.log.warn("live.voices-failed", { code, retryMs: pause });
    this.deps.onHeard();
  }
}

/**
 * What goes between two sentences: noise as faint as the quietest moment just
 * heard. Perfect silence beside a room's noise makes the diarizer take two
 * voices for one (bench/results/live-voices-app-2027-01-01.md).
 */
export function roomQuiet(recent: Int16Array): Int16Array {
  let least = Number.POSITIVE_INFINITY;
  for (let from = 0; from + QUIET <= recent.length; from += QUIET) {
    let energy = 0;
    for (const sample of recent.subarray(from, from + QUIET)) energy += sample * sample;
    least = Math.min(least, energy / QUIET);
  }
  const quiet = new Int16Array(FLUSH);
  if (!Number.isFinite(least)) return quiet;
  const peak = Math.min(QUIET_MAX, Math.sqrt(3 * least));
  return quiet.map(() => Math.round((2 * Math.random() - 1) * peak));
}

const nameOf = (error: unknown) => (error instanceof Error ? error.name : "unknown");

/** A voice heard again keeps a number only on this much of the same speech. */
const MATCH_MIN = 3 * RATE;
const MATCH_OWN = 0.6;
const MATCH_THEIRS = 0.5;

/**
 * The numbers of the voices `again` names anew, by what both cover of the
 * same speech (`parts`): at least 3 s, most of what the new voice says there
 * and half of what the number says; one number each, the surest first. A
 * voice left out is someone the conversation has no clear number for.
 */
export function matchVoices(
  again: readonly VoicedTurn[],
  known: readonly VoicedTurn[],
  parts: readonly Part[],
): Map<number, number> {
  const shared = new Map<string, { voice: number; number: number; samples: number }>();
  const own = new Map<number, number>();
  const theirs = new Map<number, number>();
  const count = (into: Map<number, number>, key: number, samples: number) =>
    into.set(key, (into.get(key) ?? 0) + samples);
  for (const turn of again) count(own, turn.voice, turn.to - turn.from);
  for (const turn of known) {
    for (const part of parts) {
      const samples = common(turn, part);
      if (samples > 0) count(theirs, turn.voice, samples);
    }
    for (const other of again) {
      const samples = common(turn, other);
      if (samples <= 0) continue;
      const key = `${other.voice}:${turn.voice}`;
      const entry = shared.get(key) ?? { voice: other.voice, number: turn.voice, samples: 0 };
      entry.samples += samples;
      shared.set(key, entry);
    }
  }
  const names = new Map<number, number>();
  const given = new Set<number>();
  for (const { voice, number, samples } of [...shared.values()].toSorted(
    (a, b) => b.samples - a.samples,
  )) {
    if (names.has(voice) || given.has(number) || samples < MATCH_MIN) continue;
    if (samples < MATCH_OWN * (own.get(voice) ?? 0)) continue;
    if (samples < MATCH_THEIRS * (theirs.get(number) ?? 0)) continue;
    names.set(voice, number);
    given.add(number);
  }
  return names;
}

function common(a: Part, b: Part): number {
  if (a.trackRunId !== b.trackRunId) return 0;
  return Math.max(0, Math.min(a.to, b.to) - Math.max(a.from, b.from));
}

/** Forgets what a conversation knows outside the speech it still has. */
function keepWithin(conversation: Conversation, extents: readonly VoicedExtent[]): void {
  // Sentences that touch hold a turn between them, once.
  const speech: Spans = new Map();
  for (const extent of extents) add(speech, extent.trackRunId, extent);
  conversation.turns = conversation.turns.flatMap((turn) =>
    intersect(turn, speech)
      .filter((part) => part.to - part.from >= MIN_TURN)
      .map((part) => ({ ...part, voice: turn.voice })),
  );
  for (const [trackRunId, spans] of conversation.covered) {
    conversation.covered.set(
      trackRunId,
      spans.flatMap((span) => intersect({ trackRunId, ...span }, speech)),
    );
  }
}

const msAt = (extent: VoicedExtent, sample: number) =>
  extent.startMs + ((sample - extent.from) * 1000) / RATE;

function quietest(stream: Stream, from: number, to: number): number {
  const begin = stream.samples - stream.recent.length;
  const at = Math.max(begin, Math.round(from * RATE));
  const until = Math.min(stream.samples, Math.round(to * RATE));
  return at / RATE + quietestMoment(stream.recent.subarray(at - begin, until - begin));
}

/** Adds a span to a run's, joined where they touch. */
function add(spans: Spans, trackRunId: number, { from, to }: Span): void {
  if (to <= from) return;
  const merged: Span[] = [];
  let span = { from, to };
  for (const other of spans.get(trackRunId) ?? []) {
    if (other.to < span.from || other.from > span.to) merged.push(other);
    else span = { from: Math.min(span.from, other.from), to: Math.max(span.to, other.to) };
  }
  merged.push(span);
  spans.set(
    trackRunId,
    merged.toSorted((a, b) => a.from - b.from),
  );
}

/** What of `part` is in none of the spans. */
function subtract(part: Part, spans: Spans): Part[] {
  const out: Part[] = [];
  let { from } = part;
  for (const span of spans.get(part.trackRunId) ?? []) {
    if (span.to <= from || span.from >= part.to) continue;
    if (span.from > from) out.push({ trackRunId: part.trackRunId, from, to: span.from });
    from = span.to;
  }
  if (from < part.to) out.push({ trackRunId: part.trackRunId, from, to: part.to });
  return out;
}

function intersect(part: Part, spans: Spans): Part[] {
  return (spans.get(part.trackRunId) ?? []).flatMap((span) => {
    const from = Math.max(part.from, span.from);
    const to = Math.min(part.to, span.to);
    return to > from ? [{ trackRunId: part.trackRunId, from, to }] : [];
  });
}
