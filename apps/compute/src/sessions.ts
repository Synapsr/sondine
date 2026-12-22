import { randomBytes } from "node:crypto";
import { EngineError, READABLE_FAILED, type AsrEngine, type AsrResult } from "@sondine/engines";
import {
  CHUNK_BYTES,
  CHUNK_LABEL,
  Command,
  COMMAND_LABEL,
  FailureReason,
  FIRST_COMMAND,
  MAX_MISSING,
  STATE_LABEL,
  type AsrJob,
  type Channel,
  type SessionState,
} from "@sondine/engines/remote";
import { DEFAULT_ROOM_WAIT_MS, shortOf, type EngineNeed, type Room } from "./room.ts";
import { workerFailureFields } from "./worker-failure.ts";

// The requests a server holds, in memory only: their audio as it arrives, one
// at a time on the engine, taking turns between clients, and the result until
// its client has it. Everything of a session is dropped with it. A server with
// several engines (ADR 066) keeps one loaded at a time: a request for another
// lets go of it first, in its turn. With a `room`, an engine that is not loaded
// runs only once the card and the memory have room for it: its requests wait,
// and a request for an engine that fits goes before them.

export interface SessionLimits {
  /** Audio held at once, over every session. */
  readonly maxBytes: number;
  readonly maxSessions: number;
  readonly maxPerClient: number;
  /** An upload that stopped, a client that asks nothing more. */
  readonly idleMs: number;
  /** A result nobody fetched, whoever keeps asking. */
  readonly keepResultMs: number;
  /** The longest any session lives, whatever its client does. */
  readonly maxAgeMs: number;
  /** The engine lets go of the GPU after this long without work; `Infinity` keeps it. */
  readonly unloadMs: number;
  /** A request waiting for room longer than this goes back to its Mac as `busy`. */
  readonly roomWaitMs: number;
  /** How often waiting requests look at the room again. */
  readonly roomCheckMs: number;
  /** After an engine failed to load for lack of room, how long before it is tried again. */
  readonly loadRetryMs: number;
}

export const defaultLimits: SessionLimits = {
  maxBytes: 1.5 * 1024 ** 3,
  maxSessions: 30,
  maxPerClient: 2,
  idleMs: 10 * 60_000,
  keepResultMs: 10 * 60_000,
  maxAgeMs: 6 * 3_600_000,
  unloadMs: 180_000,
  // Well under the 30 min a Mac waits without change before it gives up.
  roomWaitMs: DEFAULT_ROOM_WAIT_MS,
  roomCheckMs: 5_000,
  loadRetryMs: 60_000,
};

interface Session {
  readonly id: string;
  readonly clientId: string;
  readonly channel: Channel;
  readonly job: AsrJob;
  /** The engine it runs on: one of `SessionsOptions.engines`, or the default's null. */
  readonly engineId: string | null;
  /** The hours of its place one hour of its audio costs (ADR 066). */
  readonly weight: number;
  readonly bytes: number;
  readonly chunkCount: number;
  chunks: (Buffer | null)[];
  /** The audio, once put together: kept while the request waits to run again. */
  audio: Int16Array | null;
  /** Since when it waits for room this time; null while it does not. */
  waitingSince: number | null;
  /**
   * When it first had to wait: a try that failed does not start the count
   * again, so an engine that never loads gives the request back in time.
   */
  firstWaitedAt: number | null;
  received: number;
  state: SessionState;
  /** Of the last thing its client did, or its result: idle counts from here. */
  touchedAt: number;
  readonly openedAt: number;
  settledAt: number | null;
  counter: bigint;
  /** The last command's counter: an older one is a replay. */
  command: bigint;
  readonly cancel: AbortController;
  readonly waiting: Set<() => void>;
}

export type ServerLog = (event: string, fields?: Readonly<Record<string, string | number>>) => void;

export interface SessionsOptions {
  /** The default engine. */
  readonly engine: AsrEngine;
  /** Every engine by the id the server names it, the default's included (ADR 066). */
  readonly engines?: ReadonlyMap<string, AsrEngine>;
  readonly limits?: Partial<SessionLimits>;
  readonly log?: ServerLog;
  readonly now?: () => number;
  /** Whether a client may still use the server; a removed one's sessions go. */
  readonly known?: (clientId: string) => boolean;
  /**
   * A request ended with its result: its client's seconds of audio, and the
   * engine that heard them with its weight (null: the default, weighing 1).
   */
  readonly onTranscribed?: (
    clientId: string,
    seconds: number,
    engine: SessionEngine | null,
  ) => void;
  /** The card's and the memory's room; none: every engine fits, as before. */
  readonly room?: Room;
  /** What each engine takes once loaded, by the id the server names it. */
  readonly needs?: ReadonlyMap<string, EngineNeed>;
}

/** The engine a session runs on, by the id the server names it, and its weight. */
export interface SessionEngine {
  readonly id: string;
  readonly weight: number;
}

/** Why a request waits: the card, the memory, or a load that just failed for room. */
export type RoomShort = "card" | "memory" | "load";

export class Sessions {
  private readonly sessions = new Map<string, Session>();
  private readonly limits: SessionLimits;
  private readonly now: () => number;
  private readonly log: ServerLog;
  /** Each client's last turn on the engine. */
  private readonly served = new Map<string, number>();
  private turns = 0;
  private current: Session | null = null;
  /** The engine that ran last, which may still hold the card. */
  private loaded: AsrEngine | null = null;
  private unloadTimer: NodeJS.Timeout | null = null;
  private roomTimer: NodeJS.Timeout | null = null;
  /** Engines that failed to load for room, until when they are not tried. */
  private readonly blocked = new Map<AsrEngine, number>();
  private readonly sweeper: NodeJS.Timeout;
  private readonly options: SessionsOptions;

  constructor(options: SessionsOptions) {
    this.options = options;
    this.limits = { ...defaultLimits, ...options.limits };
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => undefined);
    this.sweeper = setInterval(() => this.sweep(), 5_000);
    this.sweeper.unref();
  }

  get size(): number {
    return this.sessions.size;
  }

  /** Whether one more request of `bytes` fits. */
  hasRoom(clientId: string, bytes: number): boolean {
    let held = bytes;
    let own = 0;
    for (const session of this.sessions.values()) {
      held += session.bytes;
      if (session.clientId === clientId) own += 1;
    }
    return (
      this.sessions.size < this.limits.maxSessions &&
      own < this.limits.maxPerClient &&
      held <= this.limits.maxBytes
    );
  }

  /** Seconds a client has asked for and not been charged for yet, each at its engine's weight. */
  pendingSeconds(clientId: string): number {
    let seconds = 0;
    for (const session of this.sessions.values()) {
      const charged = session.state.state === "done" || session.state.state === "failed";
      if (session.clientId === clientId && !charged) {
        seconds += (session.job.samples / 16_000) * session.weight;
      }
    }
    return seconds;
  }

  newId(): string {
    return randomBytes(16).toString("hex");
  }

  add(id: string, clientId: string, channel: Channel, job: AsrJob, engine?: SessionEngine): void {
    const bytes = job.samples * 2;
    const chunkCount = Math.ceil(bytes / CHUNK_BYTES);
    this.sessions.set(id, {
      id,
      clientId,
      channel,
      job,
      engineId: engine?.id ?? null,
      weight: engine?.weight ?? 1,
      bytes,
      chunkCount,
      chunks: Array.from({ length: chunkCount }, () => null),
      audio: null,
      waitingSince: null,
      firstWaitedAt: null,
      received: 0,
      state: { state: "uploading", missing: [] },
      touchedAt: this.now(),
      openedAt: this.now(),
      settledAt: null,
      counter: 0n,
      command: FIRST_COMMAND - 1n,
      cancel: new AbortController(),
      waiting: new Set(),
    });
  }

  /** Whether a session exists and its client is still allowed. */
  has(id: string): boolean {
    const session = this.sessions.get(id);
    if (session === undefined) return false;
    if (this.options.known?.(session.clientId) !== false) return true;
    this.drop(id);
    return false;
  }

  /** One chunk; false when it is not one of this session's. The same chunk again is fine. */
  receive(id: string, index: number, sealed: Buffer): boolean {
    const session = this.sessions.get(id);
    if (session === undefined || index >= session.chunkCount) return false;
    // The last chunk's answer was lost: the client sends it again.
    if (session.state.state !== "uploading") return true;
    const last = session.chunkCount - 1;
    const plain = session.channel.toServer.open(BigInt(index), sealed, CHUNK_LABEL);
    const expected = index === last ? session.bytes - last * CHUNK_BYTES : CHUNK_BYTES;
    if (plain.length !== expected) return false;
    session.touchedAt = this.now();
    if (session.chunks[index] === null) {
      session.chunks[index] = plain;
      session.received += 1;
    }
    if (session.received < session.chunkCount) {
      this.setState(session, { state: "uploading", missing: missingOf(session) });
      return true;
    }
    this.setState(session, { state: "queued", ahead: 0 });
    this.countAhead();
    void this.next();
    return true;
  }

  /** What its client asks, read only from its sealed command; null when it is not one. */
  command(id: string, body: Buffer): Command["command"] | null {
    const session = this.sessions.get(id);
    if (session === undefined || body.length < 8) return null;
    const counter = body.readBigUInt64BE(0);
    // A command sent again, or a chunk's counter: not the client's next word.
    if (counter <= session.command) return null;
    const plain = session.channel.toServer.open(counter, body.subarray(8), COMMAND_LABEL);
    session.command = counter;
    const parsed = Command.safeParse(JSON.parse(plain.toString("utf8")));
    return parsed.success ? parsed.data.command : null;
  }

  /** The sealed state, once it changes or after `holdMs`; null when the session is gone. */
  async state(id: string, holdMs: number, gone: AbortSignal): Promise<Buffer | null> {
    const session = this.sessions.get(id);
    if (session === undefined) return null;
    session.touchedAt = this.now();
    if (session.state.state === "uploading") {
      session.state = { state: "uploading", missing: missingOf(session) };
    }
    const settled = () => session.state.state === "done" || session.state.state === "failed";
    // Asked while chunks are missing: the client sends those, nothing to wait for.
    if (!settled() && session.state.state !== "uploading" && holdMs > 0) {
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          session.waiting.delete(finish);
          gone.removeEventListener("abort", finish);
          resolve();
        };
        const timer = setTimeout(finish, holdMs);
        session.waiting.add(finish);
        gone.addEventListener("abort", finish, { once: true });
      });
    }
    if (!this.sessions.has(id)) return null;
    session.touchedAt = this.now();
    const counter = session.counter++;
    const head = Buffer.alloc(8);
    head.writeBigUInt64BE(counter);
    return Buffer.concat([
      head,
      session.channel.toClient.seal(
        counter,
        Buffer.from(JSON.stringify(session.state)),
        STATE_LABEL,
      ),
    ]);
  }

  /** Forgets a session: cancelled, or its result arrived. */
  drop(id: string): void {
    const session = this.sessions.get(id);
    if (session === undefined) return;
    this.sessions.delete(id);
    session.cancel.abort();
    for (const chunk of session.chunks) chunk?.fill(0);
    session.chunks = [];
    session.audio?.fill(0);
    session.audio = null;
    session.state = { state: "uploading", missing: [] };
    session.channel.toServer.wipe();
    session.channel.toClient.wipe();
    for (const wake of session.waiting) wake();
    this.countAhead();
  }

  dropClient(clientId: string): void {
    for (const session of this.sessions.values()) {
      if (session.clientId === clientId) this.drop(session.id);
    }
  }

  /**
   * What `engineId` (null: the default) lacks to run now; null when it fits:
   * it is loaded, nothing is known of the room, or the room is enough once the
   * engine loaded now lets go. Synchronous, for the admission (server.ts).
   */
  shortFor(engineId: string | null): RoomShort | null {
    return this.shortOfEngine(engineId === null ? this.options.engine : this.engineById(engineId));
  }

  async stop(): Promise<void> {
    clearInterval(this.sweeper);
    if (this.unloadTimer !== null) clearTimeout(this.unloadTimer);
    if (this.roomTimer !== null) clearTimeout(this.roomTimer);
    for (const id of this.sessions.keys()) this.drop(id);
    await Promise.all(this.allEngines().map((engine) => engine.unload()));
  }

  private allEngines(): AsrEngine[] {
    return [...new Set([this.options.engine, ...(this.options.engines?.values() ?? [])])];
  }

  private engineOf(session: Session): AsrEngine {
    return session.engineId === null ? this.options.engine : this.engineById(session.engineId);
  }

  private engineById(id: string): AsrEngine {
    return this.options.engines?.get(id) ?? this.options.engine;
  }

  /** The id the server names `engine` by, for its need and the log. */
  private idOf(engine: AsrEngine): string {
    for (const [id, each] of this.options.engines ?? []) if (each === engine) return id;
    return engine.manifest.id;
  }

  private shortOfEngine(engine: AsrEngine): RoomShort | null {
    if (this.loaded === engine && holds(engine)) return null;
    if ((this.blocked.get(engine) ?? 0) > this.now()) return "load";
    const need = this.options.needs?.get(this.idOf(engine));
    if (need === undefined) return null;
    const other =
      this.loaded !== null && this.loaded !== engine && holds(this.loaded) ? this.loaded : null;
    const freed = other === null ? null : (this.options.needs?.get(this.idOf(other)) ?? null);
    return shortOf(this.options.room?.latest() ?? null, need, freed);
  }

  /** A request starts to wait for room: said once, in fixed words, nothing of whose. */
  private wait(session: Session, short: RoomShort): void {
    if (session.waitingSince !== null) return;
    session.waitingSince = this.now();
    session.firstWaitedAt ??= session.waitingSince;
    this.log("waiting-for-room", { engine: this.idOf(this.engineOf(session)), short });
  }

  /** Looks at the room again in a while, and runs what then fits. */
  private checkRoomLater(): void {
    if (this.roomTimer !== null) return;
    this.roomTimer = setTimeout(() => {
      this.roomTimer = null;
      void (this.options.room?.refresh() ?? Promise.resolve(null)).then(() => this.next());
    }, this.limits.roomCheckMs);
    this.roomTimer.unref();
  }

  /**
   * Lets go of the engine that ran last when this one is another: one engine
   * holds the card at a time. Logged with the time the change took, in fixed
   * words (the engines' ids).
   */
  private async switchTo(engine: AsrEngine): Promise<void> {
    const before = this.loaded;
    this.loaded = engine;
    if (before === null || before === engine) return;
    const started = performance.now();
    await before.unload();
    await engine.load();
    this.log("engine-switched", {
      from: before.manifest.id,
      to: engine.manifest.id,
      ms: Math.round(performance.now() - started),
    });
  }

  private queued(): Session[] {
    return [...this.sessions.values()].filter(({ state }) => state.state === "queued");
  }

  /** The client served longest ago goes first; its own requests in their order. */
  private inTurn(): Session[] {
    const queued = this.queued();
    return queued.toSorted(
      (a, b) => (this.served.get(a.clientId) ?? 0) - (this.served.get(b.clientId) ?? 0),
    );
  }

  private countAhead(): void {
    const running = this.current === null ? 0 : 1;
    this.inTurn().forEach((session, index) => {
      const ahead = index + running;
      if (session.state.state === "queued" && session.state.ahead !== ahead) {
        this.setState(session, { state: "queued", ahead });
      }
    });
  }

  private async next(): Promise<void> {
    if (this.current !== null) return;
    // In turn, the first whose engine fits; the others wait, and look again later.
    let session: Session | undefined;
    for (const each of this.inTurn()) {
      if (!this.has(each.id)) continue;
      const short = this.shortOfEngine(this.engineOf(each));
      if (short === null) {
        session = each;
        break;
      }
      this.wait(each, short);
    }
    if (this.queued().some(({ waitingSince }) => waitingSince !== null)) this.checkRoomLater();
    if (session === undefined) return;
    if (session.waitingSince !== null) {
      this.log("room-found", { engine: this.idOf(this.engineOf(session)) });
      session.waitingSince = null;
    }
    this.current = session;
    this.served.set(session.clientId, ++this.turns);
    if (this.unloadTimer !== null) clearTimeout(this.unloadTimer);
    this.unloadTimer = null;
    this.setState(session, { state: "running", progress: 0 });
    this.countAhead();
    try {
      await this.transcribe(session);
    } finally {
      this.current = null;
      this.countAhead();
      const engine = this.loaded;
      // Node fires a timer of Infinity at once: a model kept loaded has none.
      if (engine !== null && Number.isFinite(this.limits.unloadMs)) {
        this.unloadTimer = setTimeout(() => {
          if (this.current === null) void engine.unload().catch(() => undefined);
        }, this.limits.unloadMs);
        this.unloadTimer.unref();
      }
      void this.next();
    }
  }

  private async transcribe(session: Session): Promise<void> {
    const { job } = session;
    // Put together once, and kept while the request may wait to run again.
    const samples = session.audio ?? new Int16Array(job.samples);
    if (session.audio === null) {
      const bytes = new Uint8Array(samples.buffer);
      session.chunks.forEach((chunk, index) => {
        if (chunk === null) return;
        bytes.set(chunk, index * CHUNK_BYTES);
        chunk.fill(0);
      });
      session.chunks = [];
      session.audio = samples;
    }
    let again = false;
    try {
      const engine = this.engineOf(session);
      await this.switchTo(engine);
      const result = await engine.transcribe(
        {
          id: session.id,
          samples,
          sampleRate: 16_000,
          speakers: job.speakers,
          timestamps: job.timestamps,
          ...(job.language === undefined ? {} : { language: job.language }),
        },
        {
          signal: session.cancel.signal,
          onProgress: (done) => {
            const progress = Math.min(1, Math.max(0, done));
            if (session.state.state !== "running") return;
            // A poll waits for a change worth showing.
            if (progress - session.state.progress >= 0.01) {
              this.setState(session, { state: "running", progress });
            }
          },
        },
      );
      if (!this.sessions.has(session.id)) return;
      // Audio the model heard to its end is charged; a cut one goes again in halves.
      if (result.stop === "complete") {
        this.options.onTranscribed?.(
          session.clientId,
          job.samples / 16_000,
          session.engineId === null ? null : { id: session.engineId, weight: session.weight },
        );
      }
      this.setState(session, { state: "done", result: remoteResult(result) });
      this.log("transcribed");
      // Without its capitals and punctuation, or with them at the second try: why, in
      // fixed words, here alone. The Mac reads « readable failed » at most.
      const { runtime, config } = result.provenance;
      const reason = config["readableReason"];
      const why = typeof reason === "string" ? { reason } : null;
      if (runtime.endsWith(READABLE_FAILED)) this.log("readable-failed", why ?? {});
      else if (why !== null) this.log("readable-retried", why);
    } catch (error) {
      if (!this.sessions.has(session.id)) return;
      const code = error instanceof EngineError ? error.code : "internal";
      const own = code === "invalid_output" || code === "rejected";
      const reason = reasonOf(error);
      // A fixed code (`untimed`…), never the engine's message, which may quote its text;
      // how the worker failed to load or died, in fixed words (Téo, 2026-12-03).
      const worker = error instanceof EngineError ? workerFailureFields(error) : null;
      this.log("failed", { code, ...(reason === null ? {} : { reason }), ...worker });
      if (code === "load_failed" || reason === "cuda-oom") {
        // The model did not load (the card or the memory full, 3 and 7 Dec
        // 2026), or the card filled during the request (it is shared): the
        // server's trouble, not the audio's. Where the room can be read, the
        // request waits in line for it, its audio kept, and its engine is not
        // tried again for a while. Else, as before, the session is forgotten,
        // so its Mac's next look reads « forgot the session », `server_busy`
        // to every Mac already installed: it waits and sends it again later,
        // nothing counted against the episode.
        if ((this.options.room?.latest() ?? null) === null) {
          this.drop(session.id);
          return;
        }
        // Waited long enough already, over every try: back to its Mac now.
        if (this.waitedTooLong(session)) {
          this.log("room-gave-up", { engine: this.idOf(this.engineOf(session)) });
          this.drop(session.id);
          return;
        }
        const engine = this.engineOf(session);
        this.blocked.set(engine, this.now() + this.limits.loadRetryMs);
        if (this.loaded === engine) this.loaded = null;
        again = true;
        this.setState(session, { state: "queued", ahead: 0 });
        this.wait(session, "load");
        return;
      }
      this.setState(session, { state: "failed", code: own ? code : "failed", reason });
    } finally {
      session.touchedAt = this.now();
      if (!again) {
        samples.fill(0);
        session.audio = null;
        session.settledAt = this.now();
      }
    }
  }

  /** Counted from its first wait, whatever ran between: under the Mac's 30 min. */
  private waitedTooLong(session: Session): boolean {
    return (
      session.firstWaitedAt !== null && this.now() - session.firstWaitedAt > this.limits.roomWaitMs
    );
  }

  private setState(session: Session, state: SessionState): void {
    session.state = state;
    for (const wake of session.waiting) wake();
  }

  private sweep(): void {
    const now = this.now();
    for (const session of this.sessions.values()) {
      const { idleMs, keepResultMs, maxAgeMs } = this.limits;
      // Queued or running too: a client that stopped asking does not want it any more.
      if (session.state.state === "queued" && this.waitedTooLong(session)) {
        // Back to its Mac as « forgot the session », `server_busy`: it sends it again later.
        this.log("room-gave-up", { engine: this.idOf(this.engineOf(session)) });
        this.drop(session.id);
        continue;
      }
      const over =
        now - session.touchedAt > idleMs ||
        now - session.openedAt > maxAgeMs ||
        (session.settledAt !== null && now - session.settledAt > keepResultMs) ||
        this.options.known?.(session.clientId) === false;
      if (over) {
        this.drop(session.id);
        this.log("expired");
      }
    }
  }
}

/** Whether an engine holds the card: loading, ready or at work. */
const holds = (engine: AsrEngine) => engine.state() !== "absent" && engine.state() !== "unloading";

function missingOf(session: Session): number[] {
  const missing: number[] = [];
  session.chunks.forEach((chunk, index) => {
    if (chunk === null && missing.length < MAX_MISSING) missing.push(index);
  });
  return missing;
}

function reasonOf(error: unknown) {
  const reason = FailureReason.safeParse(error instanceof EngineError ? error.reason : undefined);
  return reason.success ? reason.data : null;
}

function remoteResult(result: AsrResult) {
  return {
    text: result.text,
    stop: result.stop,
    segments: result.segments.map((segment) => ({
      startSec: segment.startSec,
      endSec: segment.endSec,
      text: segment.text,
      speaker: segment.speaker,
      tokens: segment.tokens.map(({ startSec, endSec, text }) => ({ startSec, endSec, text })),
    })),
    languages: [...result.languages],
    runtime: result.provenance.runtime,
    computeMs: result.metrics.computeMs,
  };
}
