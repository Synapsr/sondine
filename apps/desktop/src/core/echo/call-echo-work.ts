import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  deleteDerivedRuns,
  deletedChunks,
  episodeGeneration,
  headphonesThroughout,
  liveSourceChunkStarts,
  loadAnalysisInput,
  pendingCallEchoes,
  recordCallEcho,
  sampleAtWallMs,
  sourceChunks,
  wallMsAtSample,
  type CallEchoDecision,
  type Database,
  type DeletedChunk,
  type DerivedChunk,
  type PendingCallEcho,
  type SourceChunk,
} from "@sondine/db";
import {
  awakeTimeout,
  createSelfEchoDetector,
  EnvelopeBuilder,
  SELF_ECHO_THRESHOLDS,
  type Envelope,
  type SelfEchoDetector,
} from "@sondine/engines";
import { SAMPLE_RATE } from "@sondine/protocol";
import * as z from "zod";
import { DATA_LAYOUT } from "../../shared/data-layout";
import { planEpisodeTimeline, type EpisodeTimeline } from "../audio/episode-wav";
import { crc32, fsyncDirectory, zeroRanges } from "../audio/pcm-io";
import type { ReadTrackAudio } from "../audio/track-audio";

// A call's microphone without the far voice (ADR 055). Once a call episode
// closed, each of its microphones is looked at once (per generation of the
// episode, per version of the tool):
//
// 1. Heard through headphones all call long (`output_routes`): nothing to
//    take out.
// 2. Else a light check: ADR 035's envelope correlator, the call's tap as the
//    reference, on up to 8 stretches of 30 s where the far voice speaks. A
//    lag that stands out is a leak. It is sure of none only when it judged
//    a minute of the far voice (or nearly all of a shorter call's) and found
//    nothing; when it finds a leak, or is unsure, the canceller runs: a leak
//    it missed would be raised 26 dB by the level match.
// 3. `sondine-aec cancel`: the microphone's chunks over the episode and, for
//    each, the Mac's sound at the same wall time, on a binary pipe (no file,
//    no JSON for audio); what comes back is written as a derived run whose
//    chunks are the source's (same samples), published under retention's
//    lock. Playback reads it in place of the microphone.
//
// Nothing of the audio is logged; the numbers (decision, lag, cost) are.

/** Stretches the check judges, and their length. */
const CHECK_BLOCKS = 8;
const CHECK_BLOCK_MS = 30_000;
/** Context around a stretch, for the correlator's lag search and floor. */
const CHECK_MARGIN_MS = 3_000;
/** The far voice's speech the check must judge to be sure of no leak… */
const SURE_SPEECH_MS = 60_000;
/** …or this share of a shorter call's far speech, with at least this much. */
const SURE_SHARE = 0.8;
const SURE_MIN_SPEECH_MS = 10_000;
/**
 * ADR 035's correlator for the check, its lag search cut to 600 ms: speakers
 * play a call 5 to 300 ms late (Bluetooth included); a longer lag is the
 * rhythm of the conversation, not a leak.
 */
export const createLeakCheckDetector = (): SelfEchoDetector =>
  createSelfEchoDetector({ ...SELF_ECHO_THRESHOLDS, maxLagMs: 600 });

/** Samples per frame the tool takes: 10 ms. */
const FRAME = SAMPLE_RATE / 100;
const TOOL_TIMEOUT_MS = 30 * 60_000;

/** Core is closing: the call stays to do. */
class Cancelled extends Error {
  override readonly name = "Cancelled";
}

/** The episode changed (or went) while the tool ran: nothing published, looked at again. */
class Stale extends Error {
  override readonly name = "Stale";
}

type Cost = { readonly audioMs: number; readonly wallMs: number; readonly cpuMs: number };
const NO_COST: Cost = { audioMs: 0, wallMs: 0, cpuMs: 0 };

export interface AecTool {
  readonly binary: string;
}

const Version = z.object({ tool: z.literal("sondine-aec"), version: z.string().min(1) });
const Summary = z.object({ frames: z.number(), audioMs: z.number(), cpuMs: z.number() });

export interface CallEchoWorkDeps {
  readonly db: Database;
  readonly dataDir: string;
  readonly reader: () => ReadTrackAudio | null;
  readonly detector: SelfEchoDetector;
  readonly tool: AecTool | null;
  /** Runs `work` alone with retention (recovery, passes, scrubs): an archive file and its rows appear together. */
  readonly publish: <A>(work: () => A) => Promise<A>;
  /** Zeroes the bytes of chunks just marked deleted (a superseded derived run). */
  readonly scrub: (chunks: readonly DeletedChunk[]) => Promise<void>;
  readonly log: {
    info(event: string, fields?: Record<string, string | number | boolean | null>): void;
    warn(event: string, fields?: Record<string, string | number | boolean | null>): void;
  };
  readonly now?: () => number;
  /** Lets other work run between reads; a turn of the event loop by default. */
  readonly pause?: () => Promise<void>;
  /** Runs the tool; tests give their own. */
  readonly run?: (
    binary: string,
    args: readonly string[],
    input: AsyncIterable<Uint8Array>,
    signal: AbortSignal,
  ) => ToolRun;
}

/** A running tool: its stdout as it comes, then its exit and stderr. */
export interface ToolRun {
  readonly output: AsyncIterable<Uint8Array>;
  readonly done: Promise<{ readonly code: number | null; readonly stderr: string }>;
}

/** What the check found. */
export interface LeakCheck {
  readonly leak: boolean;
  /** Sure there is none: judged enough of the far voice and found nothing. */
  readonly sure: boolean;
  readonly lagMs: number | null;
  readonly correlation: number | null;
  readonly speechMs: number;
  readonly ms: number;
}

export type CallEchoOutcome =
  | { readonly kind: "done"; readonly call: PendingCallEcho; readonly decision: CallEchoDecision }
  | { readonly kind: "cancelled"; readonly call: PendingCallEcho }
  /** The episode changed while the tool ran: nothing kept, the call waits again. */
  | { readonly kind: "stale"; readonly call: PendingCallEcho };

export class CallEchoWork {
  readonly #deps: CallEchoWorkDeps;
  #running: Promise<void> | null = null;
  #again = false;
  #closed = false;
  readonly #abort = new AbortController();
  #version: string | null = null;

  constructor(deps: CallEchoWorkDeps) {
    this.#deps = deps;
  }

  /** Looks at every call microphone waiting; a call while it runs makes it look again at the end. */
  wake(): Promise<void> {
    if (this.#closed || this.#deps.tool === null) return Promise.resolve();
    if (this.#running !== null) {
      this.#again = true;
      return this.#running;
    }
    this.#running = (async () => {
      try {
        do {
          this.#again = false;
          for (;;) {
            if (this.#closed) break;
            const outcome = await this.next();
            if (outcome === null || outcome.kind === "cancelled") break;
          }
        } while (this.#again && !this.#closed);
      } catch (error) {
        this.#deps.log.warn("call-echo.failed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      } finally {
        this.#running = null;
      }
    })();
    return this.#running;
  }

  /** Stops the work at its next step and the tool with it; what was not finished stays to do. */
  async close(): Promise<void> {
    this.#closed = true;
    this.#abort.abort();
    await this.#running;
  }

  /** The next call microphone waiting, looked at; null when none waits. */
  async next(): Promise<CallEchoOutcome | null> {
    const tool = this.#deps.tool;
    if (tool === null) return null;
    const version = await this.#toolVersion(tool);
    const [call] = pendingCallEchoes(this.#deps.db, { toolVersion: version, limit: 1 });
    if (call === undefined) return null;
    try {
      const decision = await this.#settle(call, tool, version);
      return { kind: "done", call, decision };
    } catch (error) {
      if (error instanceof Cancelled || this.#closed) return { kind: "cancelled", call };
      if (error instanceof Stale) return { kind: "stale", call };
      this.#deps.log.warn("call-echo.cancel-failed", {
        episodeId: call.episodeId,
        error: error instanceof Error ? error.name : "unknown",
      });
      await this.#decide(call, "failed", null, NO_COST, version);
      return { kind: "done", call, decision: "failed" };
    }
  }

  async #toolVersion(tool: AecTool): Promise<string> {
    if (this.#version !== null) return this.#version;
    const run = (this.#deps.run ?? runTool)(tool.binary, ["version"], empty(), this.#abort.signal);
    const out: Uint8Array[] = [];
    for await (const chunk of run.output) out.push(chunk);
    const { code } = await run.done;
    if (code !== 0) throw new Error(`sondine-aec version exited with ${code}`);
    this.#version = Version.parse(JSON.parse(Buffer.concat(out).toString("utf8"))).version;
    return this.#version;
  }

  async #settle(call: PendingCallEcho, tool: AecTool, version: string): Promise<CallEchoDecision> {
    const { db } = this.#deps;
    if (headphonesThroughout(db, { fromMs: call.startedAtMs, toMs: call.endedAtMs })) {
      await this.#decide(call, "headphones", null, NO_COST, version);
      return "headphones";
    }
    const read = this.#deps.reader();
    if (read === null) throw new Cancelled();
    const input = loadAnalysisInput(db, call.episodeId);
    if (input === null) throw new Cancelled();
    const timeline = planEpisodeTimeline(input, (trackRunId, sample) =>
      wallMsAtSample(db, trackRunId, sample),
    );
    const micExtents = timeline.extents.filter(
      (extent) => extent.trackRunId === call.micTrackRunId,
    );
    const refRuns = timeline.tracks
      .filter(
        (track) => !track.trackKey.startsWith("input:") && !track.trackKey.startsWith("phone:"),
      )
      .flatMap((track) => track.trackRunIds);
    const chunks =
      micExtents.length === 0 || refRuns.length === 0
        ? []
        : chunksOver(db, call.micTrackRunId, micExtents);
    if (chunks.length === 0) {
      await this.#decide(call, "no_audio", null, NO_COST, version);
      return "no_audio";
    }
    const check = await checkLeak(timeline, read, call.micTrackRunId, refRuns, {
      detector: this.#deps.detector,
      pause: this.#deps.pause ?? nextTurn,
      closed: () => this.#closed,
    });
    if (!check.leak && check.sure) {
      await this.#decide(call, "no_leak", check, NO_COST, version);
      this.#deps.log.info("call-echo.no-leak", {
        episodeId: call.episodeId,
        ...checkFields(check),
      });
      return "no_leak";
    }
    const startedAt = performance.now();
    const cancelled = await this.#cancel(call, tool, read, chunks, refRuns);
    const cost = {
      audioMs: cancelled.audioMs,
      wallMs: Math.round(performance.now() - startedAt),
      cpuMs: cancelled.cpuMs,
    };
    // Under retention's lock, as one step with the rows: what was deleted,
    // expired or taken (« text only ») while the tool ran never becomes readable.
    const published = await this.#deps.publish(() => {
      if (episodeGeneration(db, call.episodeId) !== call.inputGeneration) {
        rmSync(cancelled.tmpPath, { force: true });
        return null;
      }
      const live = liveSourceChunkStarts(db, call.micTrackRunId);
      const gone = cancelled.derived.chunks.filter((chunk) => !live.has(chunk.sampleStart));
      const kept = cancelled.derived.chunks.filter((chunk) => live.has(chunk.sampleStart));
      if (kept.length === 0) {
        rmSync(cancelled.tmpPath, { force: true });
        return this.#recordAndSupersede(call, "no_audio", check, NO_COST, version);
      }
      zeroRanges(
        cancelled.tmpPath,
        gone.map((chunk) => ({ position: chunk.byteOffset, length: chunk.sampleCount * 2 })),
      );
      renameSync(cancelled.tmpPath, cancelled.finalPath);
      fsyncDirectory(dirname(cancelled.finalPath));
      try {
        return this.#recordAndSupersede(call, "cancelled", check, cost, version, {
          ...cancelled.derived,
          chunks: kept,
        });
      } catch (error) {
        rmSync(cancelled.finalPath, { force: true });
        throw error;
      }
    });
    if (published === null) throw new Stale();
    if (published.superseded.length > 0) await this.#deps.scrub(published.superseded);
    if (published.decision === "no_audio") return "no_audio";
    this.#deps.log.info("call-echo.cancelled", {
      episodeId: call.episodeId,
      ...checkFields(check),
      audioMs: cost.audioMs,
      wallMs: cost.wallMs,
      cpuMs: cost.cpuMs,
    });
    return "cancelled";
  }

  /** Records a decision and deletes the copy it replaces, alone with retention; then scrubs it. */
  async #decide(
    call: PendingCallEcho,
    decision: Exclude<CallEchoDecision, "cancelled">,
    check: LeakCheck | null,
    cost: Cost,
    version: string,
  ): Promise<void> {
    const recorded = await this.#deps.publish(() =>
      this.#recordAndSupersede(call, decision, check, cost, version),
    );
    if (recorded.superseded.length > 0) await this.#deps.scrub(recorded.superseded);
  }

  /** The decision's row, and the chunks of the derived run it replaced, marked deleted for the scrubber. */
  #recordAndSupersede(
    call: PendingCallEcho,
    decision: CallEchoDecision,
    check: LeakCheck | null,
    cost: Cost,
    version: string,
    derived?: Parameters<typeof recordCallEcho>[1]["derived"],
  ): { readonly decision: CallEchoDecision; readonly superseded: readonly DeletedChunk[] } {
    const recorded = this.#record(call, decision, check, cost, version, derived);
    return {
      decision,
      superseded: deletedChunks(
        this.#deps.db,
        deleteDerivedRuns(this.#deps.db, recorded.superseded),
      ),
    };
  }

  #record(
    call: PendingCallEcho,
    decision: CallEchoDecision,
    check: LeakCheck | null,
    cost: Cost,
    version: string,
    derived?: Parameters<typeof recordCallEcho>[1]["derived"],
  ) {
    return recordCallEcho(this.#deps.db, {
      episodeId: call.episodeId,
      micTrackRunId: call.micTrackRunId,
      inputGeneration: call.inputGeneration,
      decision,
      checkLagMs: check?.lagMs ?? null,
      checkCorrelation: check?.correlation ?? null,
      checkSpeechMs: check?.speechMs ?? 0,
      checkMs: check?.ms ?? 0,
      cancelledAudioMs: cost.audioMs,
      cancelWallMs: cost.wallMs,
      cancelCpuMs: cost.cpuMs,
      toolVersion: version,
      nowMs: (this.#deps.now ?? Date.now)(),
      ...(derived === undefined ? {} : { derived }),
    });
  }

  /** Streams the microphone's chunks and the Mac's sound through the tool into a derived archive file. */
  async #cancel(
    call: PendingCallEcho,
    tool: AecTool,
    read: ReadTrackAudio,
    chunks: readonly SourceChunk[],
    refRuns: readonly number[],
  ) {
    const { db, dataDir } = this.#deps;
    const pause = this.#deps.pause ?? nextTurn;
    // Retention's startup recovery removes the archive's temporary files: it runs first.
    await this.#deps.publish(() => undefined);
    const uid = randomUUID();
    const archiveRelPath = `${DATA_LAYOUT.archiveDir}/aec/${uid}/0001.pcm`;
    const spoolRelPath = `${DATA_LAYOUT.spoolDir}/aec/${uid}/0001.pcm`;
    const finalPath = join(dataDir, archiveRelPath);
    const tmpPath = `${finalPath}.tmp`;
    mkdirSync(dirname(finalPath), { recursive: true, mode: 0o700 });
    const closed = () => this.#closed;
    async function* frames(): AsyncGenerator<Uint8Array> {
      for (const chunk of chunks) {
        if (closed()) throw new Cancelled();
        const near = read({
          trackRunId: call.micTrackRunId,
          sampleStart: chunk.sampleStart,
          sampleEnd: chunk.sampleStart + chunk.sampleCount,
        }).samples;
        const far = farAt(db, read, refRuns, chunk.wallMs, chunk.sampleCount);
        yield interleave(far, near);
        await pause();
      }
    }
    const run = (this.#deps.run ?? runTool)(tool.binary, ["cancel"], frames(), this.#abort.signal);
    const out = openSync(tmpPath, "w", 0o600);
    const derived: DerivedChunk[] = [];
    try {
      // The tool answers frame for frame: each chunk's samples, then its padding, dropped.
      let pending = Buffer.alloc(0);
      let index = 0;
      let byteOffset = 0;
      const padded = (chunk: SourceChunk) => Math.ceil(chunk.sampleCount / FRAME) * FRAME * 2;
      for await (const piece of run.output) {
        pending = pending.length === 0 ? Buffer.from(piece) : Buffer.concat([pending, piece]);
        for (;;) {
          const chunk = chunks[index];
          if (chunk === undefined || pending.length < padded(chunk)) break;
          const bytes = pending.subarray(0, chunk.sampleCount * 2);
          writeSync(out, bytes, 0, bytes.length, byteOffset);
          derived.push({
            sampleStart: chunk.sampleStart,
            sampleCount: chunk.sampleCount,
            wallMs: chunk.wallMs,
            byteOffset,
            crc32: crc32(bytes),
          });
          byteOffset += bytes.length;
          pending = pending.subarray(padded(chunk));
          index += 1;
        }
      }
      const { code, stderr } = await run.done;
      if (this.#closed) throw new Cancelled();
      if (code !== 0 || index !== chunks.length) {
        throw new Error(
          `sondine-aec exited with ${code} after ${index} of ${chunks.length} chunks`,
        );
      }
      fsyncSync(out);
      const summary = Summary.parse(JSON.parse(stderr.trim().split("\n").at(-1) ?? "{}"));
      return {
        tmpPath,
        finalPath,
        audioMs: Math.round(
          (derived.reduce((sum, c) => sum + c.sampleCount, 0) * 1000) / SAMPLE_RATE,
        ),
        cpuMs: Math.round(summary.cpuMs),
        derived: { uid, archiveRelPath, spoolRelPath, chunks: derived },
      };
    } catch (error) {
      rmSync(tmpPath, { force: true });
      throw error;
    } finally {
      closeSync(out);
    }
  }
}

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

async function* empty(): AsyncGenerator<Uint8Array> {}

function checkFields(check: LeakCheck) {
  return {
    leak: check.leak,
    sure: check.sure,
    lagMs: check.lagMs,
    correlation: check.correlation,
    checkSpeechMs: check.speechMs,
    checkMs: check.ms,
  };
}

/**
 * The check: the envelope correlator on the stretches where the far voice
 * speaks most. Reads only what playback mixes; writes nothing.
 */
export async function checkLeak(
  timeline: EpisodeTimeline,
  read: ReadTrackAudio,
  micRunId: number,
  refRuns: readonly number[],
  options: {
    readonly detector: SelfEchoDetector;
    readonly pause?: () => Promise<void>;
    readonly closed?: () => boolean;
  },
): Promise<LeakCheck> {
  const startedAt = performance.now();
  const far = timeline.speech.filter((span) => span.track === "computer");
  const totalMs = far.reduce((sum, span) => sum + span.endMs - span.startMs, 0);
  const origin = timeline.startedAtMs ?? 0;
  let speechMs = 0;
  let lagMs: number | null = null;
  let correlation: number | null = null;
  for (const block of checkBlocks(far, origin, timeline.samples)) {
    if (options.closed?.() === true) throw new Cancelled();
    const from = Math.max(0, block.from - (CHECK_MARGIN_MS * SAMPLE_RATE) / 1000);
    const to = Math.min(timeline.samples, block.to + (CHECK_MARGIN_MS * SAMPLE_RATE) / 1000);
    const mic = envelopeOver(timeline, new Set([micRunId]), from, to, read);
    const reference = envelopeOver(timeline, new Set(refRuns), from, to, read);
    const verdict = options.detector.detect({
      mic,
      reference,
      // The tap is all the speakers played: where it is silent, they played nothing.
      captured: new Uint8Array(reference.db.length).fill(1),
      fromMs: origin + (block.from * 1000) / SAMPLE_RATE,
      toMs: origin + (block.to * 1000) / SAMPLE_RATE,
    });
    speechMs += block.speechMs;
    if (verdict.lagMs !== null && (correlation === null || verdict.correlation > correlation)) {
      lagMs = verdict.lagMs;
      correlation = verdict.correlation;
    }
    await (options.pause ?? nextTurn)();
  }
  const sure =
    totalMs >= SURE_MIN_SPEECH_MS &&
    (speechMs >= SURE_SPEECH_MS || speechMs >= SURE_SHARE * totalMs);
  return {
    leak: lagMs !== null,
    sure,
    lagMs,
    correlation: correlation === null ? null : Math.round(correlation * 1000) / 1000,
    speechMs,
    ms: Math.round(performance.now() - startedAt),
  };
}

/** The microphone's chunks with audio that meet the episode's extents of it. */
function chunksOver(
  db: Database,
  micRunId: number,
  extents: readonly { readonly sampleStart: number; readonly sampleEnd: number }[],
): SourceChunk[] {
  const from = Math.min(...extents.map((extent) => extent.sampleStart));
  const to = Math.max(...extents.map((extent) => extent.sampleEnd));
  return sourceChunks(db, micRunId, { sampleStart: from, sampleEnd: to }).filter((chunk) =>
    extents.some(
      (extent) =>
        chunk.sampleStart < extent.sampleEnd &&
        chunk.sampleStart + chunk.sampleCount > extent.sampleStart,
    ),
  );
}

/** The Mac's sound at the wall time of a microphone chunk: each computer run's samples there, summed. */
function farAt(
  db: Database,
  read: ReadTrackAudio,
  runs: readonly number[],
  wallMs: number,
  count: number,
): Int16Array {
  const sum = new Int32Array(count);
  for (const run of runs) {
    const start = sampleAtWallMs(db, run, wallMs);
    if (start === null) continue;
    const audio = read({ trackRunId: run, sampleStart: start, sampleEnd: start + count }).samples;
    for (let i = 0; i < count; i++) sum[i] = (sum[i] ?? 0) + (audio[i] ?? 0);
  }
  return Int16Array.from(sum, (value) => Math.max(-32_768, Math.min(32_767, value)));
}

/** Frames of 160 far samples then 160 near ones, the last frame padded with silence. */
export function interleave(far: Int16Array, near: Int16Array): Uint8Array {
  const frames = Math.ceil(near.length / FRAME);
  const out = new Int16Array(frames * FRAME * 2);
  for (let frame = 0; frame < frames; frame++) {
    const at = frame * FRAME;
    out.set(far.subarray(at, Math.min(at + FRAME, far.length)), frame * FRAME * 2);
    out.set(near.subarray(at, Math.min(at + FRAME, near.length)), frame * FRAME * 2 + FRAME);
  }
  return new Uint8Array(out.buffer);
}

/** Up to `CHECK_BLOCKS` 30 s stretches of the timeline, those where the far voice speaks most, in order. */
export function checkBlocks(
  far: readonly { readonly startMs: number; readonly endMs: number }[],
  originMs: number,
  samples: number,
): { readonly from: number; readonly to: number; readonly speechMs: number }[] {
  const blockSamples = (CHECK_BLOCK_MS * SAMPLE_RATE) / 1000;
  const count = Math.ceil(samples / blockSamples);
  const speech = new Float64Array(count);
  for (const span of far) {
    for (let block = 0; block < count; block++) {
      const blockFrom = originMs + block * CHECK_BLOCK_MS;
      const overlap =
        Math.min(span.endMs, blockFrom + CHECK_BLOCK_MS) - Math.max(span.startMs, blockFrom);
      if (overlap > 0) speech[block] = (speech[block] ?? 0) + overlap;
    }
  }
  return [...speech.keys()]
    .filter((block) => (speech[block] ?? 0) > 0)
    .toSorted((a, b) => (speech[b] ?? 0) - (speech[a] ?? 0) || a - b)
    .slice(0, CHECK_BLOCKS)
    .toSorted((a, b) => a - b)
    .map((block) => ({
      from: block * blockSamples,
      to: Math.min(samples, (block + 1) * blockSamples),
      speechMs: Math.round(speech[block] ?? 0),
    }));
}

/** A 10 ms envelope of `runs` over timeline samples `[from, to)`, as playback places them. */
function envelopeOver(
  timeline: EpisodeTimeline,
  runs: ReadonlySet<number>,
  from: number,
  to: number,
  read: ReadTrackAudio,
): Envelope {
  const builder = new EnvelopeBuilder(
    (timeline.startedAtMs ?? 0) + (from * 1000) / SAMPLE_RATE,
    to - from,
  );
  for (const extent of timeline.extents) {
    if (!runs.has(extent.trackRunId)) continue;
    const a = Math.max(from, extent.offset);
    const b = Math.min(to, extent.offset + extent.sampleEnd - extent.sampleStart);
    if (b <= a) continue;
    const audio = read({
      trackRunId: extent.trackRunId,
      sampleStart: extent.sampleStart + a - extent.offset,
      sampleEnd: extent.sampleStart + b - extent.offset,
    });
    builder.push(a - from, audio.samples);
  }
  return builder.finish();
}

/** Spawns the tool, feeding `input` to its stdin as it reads. */
export function runTool(
  binary: string,
  args: readonly string[],
  input: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
): ToolRun {
  const child = spawn(binary, [...args], {
    stdio: ["pipe", "pipe", "pipe"],
    signal,
  });
  // Awake time, as every engine's deadline: a sleep is not the tool hanging.
  const deadline = awakeTimeout(() => child.kill(), TOOL_TIMEOUT_MS);
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-4000);
  });
  // The tool may exit before it read everything (EPIPE): its exit says why.
  child.stdin.on("error", () => undefined);
  const done = new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
    child.on("error", (error) => {
      deadline.clear();
      reject(error);
    });
    child.on("close", (code) => {
      deadline.clear();
      resolve({ code, stderr });
    });
  });
  // The caller reads stdout before it awaits `done`: a spawn failure or an
  // abort rejects it meanwhile, which must not count as unhandled.
  done.catch(() => undefined);
  void (async () => {
    try {
      for await (const piece of input) {
        if (!child.stdin.write(piece)) {
          await new Promise<void>((resolve) => child.stdin.once("drain", () => resolve()));
        }
      }
    } catch {
      child.kill();
    } finally {
      child.stdin.end();
    }
  })();
  return { output: child.stdout, done };
}
