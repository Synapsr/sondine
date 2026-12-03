import { spawn } from "node:child_process";
import {
  EngineError,
  type AsrCapabilities,
  type AsrEngine,
  type AsrRequest,
  type AsrResult,
  type AsrSegment,
  type EngineManifest,
  type EngineResources,
  type TranscribeOptions,
} from "./contract.ts";
import { DIARIZER_ARTIFACT } from "./models/catalog.ts";
import type { InstalledArtifact } from "./models/store.ts";
import { SPEECH_CPP_RUNTIME } from "./speech-cpp/runtime.ts";

// The light final transcription of a Mac under 32 GB (ADR 062): speech.cpp's
// Sortformer finds who speaks when, each stretch of speech is cut where the
// main voice changes, and a light engine transcribes each piece, which keeps
// its voice. The path the bench measured as "split"
// (`bench/results/diarization-coreml-2026-12-03.md`): 30.2 % tcpWER with
// Qwen3-ASR 1.7B, 33.8 % with Parakeet, against Nemotron's 17.9 %.

/** A voice's turn, seconds from the start of the audio. */
export interface VoiceTurn {
  readonly speaker: string;
  readonly start: number;
  readonly end: number;
}

/** A stretch of the audio given to one voice. */
export interface VoicePiece {
  readonly start: number;
  readonly end: number;
  /** The voice's name in the turns; "?" where no voice was heard in the whole region. */
  readonly speaker: string;
}

const FRAME_S = 0.01;

/**
 * Cuts each speech region where the main voice changes: a frame keeps the
 * voice of the frame before while that voice still speaks (so an overlap goes
 * to whoever held the floor), else takes the voice that speaks most in the
 * second around it; frames with no voice stay with their neighbours, and
 * pieces under `minPieceS` join the piece before.
 */
export function splitAtVoices(
  regions: readonly { readonly start: number; readonly end: number }[],
  turns: readonly VoiceTurn[],
  durationS: number,
  minPieceS = 0.5,
): VoicePiece[] {
  const frames = Math.ceil(durationS / FRAME_S) + 1;
  const activity = new Map<string, Uint8Array>();
  for (const turn of turns) {
    let row = activity.get(turn.speaker);
    if (row === undefined) {
      row = new Uint8Array(frames);
      activity.set(turn.speaker, row);
    }
    row.fill(1, Math.max(0, Math.round(turn.start / FRAME_S)), Math.round(turn.end / FRAME_S));
  }
  const rows = [...activity.entries()];
  const near = (row: Uint8Array, f: number) => {
    let sum = 0;
    for (let g = Math.max(0, f - 50); g < Math.min(frames, f + 50); g += 1) sum += row[g] ?? 0;
    return sum;
  };
  const pieces: VoicePiece[] = [];
  for (const region of regions) {
    const from = Math.max(0, Math.round(region.start / FRAME_S));
    const to = Math.min(frames, Math.round(region.end / FRAME_S));
    const labels: (string | null)[] = [];
    let current: string | null = null;
    for (let f = from; f < to; f += 1) {
      const active = rows.filter(([, row]) => row[f] === 1);
      if (current !== null && active.some(([speaker]) => speaker === current)) {
        labels.push(current);
        continue;
      }
      if (active.length > 0) {
        current = active.toSorted((a, b) => near(b[1], f) - near(a[1], f))[0]?.[0] ?? null;
      }
      labels.push(current);
    }
    const first = labels.find((label) => label !== null) ?? "?";
    const runs: { start: number; end: number; speaker: string }[] = [];
    labels.forEach((label, i) => {
      const speaker = label ?? first;
      const last = runs.at(-1);
      if (last !== undefined && last.speaker === speaker) last.end = (from + i + 1) * FRAME_S;
      else runs.push({ start: (from + i) * FRAME_S, end: (from + i + 1) * FRAME_S, speaker });
    });
    const merged: typeof runs = [];
    for (const piece of runs) {
      const last = merged.at(-1);
      if (
        last !== undefined &&
        (piece.end - piece.start < minPieceS || last.speaker === piece.speaker)
      ) {
        last.end = piece.end;
      } else merged.push({ ...piece });
    }
    // A short first piece has none before it: it joins the next one, so no
    // sample of the region is lost (the bench's rule too).
    const [head, next] = merged;
    if (head !== undefined && next !== undefined && head.end - head.start < minPieceS) {
      next.start = head.start;
      merged.shift();
    }
    pieces.push(...merged);
  }
  return pieces;
}

/** The turns `speech diarize --format json` writes for one file. */
export function parseDiarization(stdout: string): VoiceTurn[] {
  const line = stdout
    .trim()
    .split("\n")
    .findLast((each) => each.trim() !== "");
  if (line === undefined) throw new EngineError("invalid_output", "the diarizer wrote nothing");
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (error) {
    throw new EngineError("invalid_output", "the diarizer wrote no JSON", {
      cause: error,
      reason: "not-json",
    });
  }
  const segments = (parsed as { segments?: unknown }).segments;
  if (!Array.isArray(segments)) {
    throw new EngineError("invalid_output", "the diarizer wrote no segments", {
      reason: "no-segments",
    });
  }
  return segments.flatMap((segment: unknown) => {
    const { start, end, speaker } = (segment ?? {}) as Record<string, unknown>;
    return typeof start === "number" &&
      typeof end === "number" &&
      typeof speaker === "number" &&
      end > start
      ? [{ speaker: String(speaker), start, end }]
      : [];
  });
}

/** 16-bit mono PCM at 16 kHz as a WAVE file, which `speech diarize` reads. */
export function waveFile(samples: Int16Array): Buffer {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.byteLength, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.byteLength, 40);
  return Buffer.concat([header, data]);
}

export interface DiarizeOptions {
  readonly signal?: AbortSignal;
  /** The diarizer's process, while it runs: core samples its memory as the worker's. */
  readonly onPid?: (pid: number | undefined) => void;
}

/**
 * Finds who speaks when in `samples`; rejects with an `EngineError`, once
 * its process has exited.
 */
export type Diarize = (samples: Int16Array, options?: DiarizeOptions) => Promise<VoiceTurn[]>;

/**
 * `speech diarize` on the audio, offline, one process per request. The audio
 * goes in on stdin as a WAVE file (`/dev/stdin`): the speech helper's sandbox
 * reads no file but the models (ADR 040's entitlements), and nothing is
 * written to disk. The process ends with the request, or is killed by its
 * own pid when the request is cancelled.
 */
/**
 * How long after its process exited the diarizer's pipes may stay open (a
 * process it left holds them) before the request settles anyway.
 */
export const DIARIZER_CLOSE_GRACE_MS = 2_000;

export function speechDiarizer(
  speechBinary: string,
  model: InstalledArtifact,
  { closeGraceMs = DIARIZER_CLOSE_GRACE_MS }: { readonly closeGraceMs?: number } = {},
): Diarize {
  return (samples, { signal, onPid } = {}) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted === true) {
        reject(new EngineError("cancelled", "cancelled before the diarizer started"));
        return;
      }
      const child = spawn(
        speechBinary,
        ["diarize", model.path, "--format", "json", "--device", "gpu", "/dev/stdin"],
        { stdio: ["pipe", "pipe", "pipe"] },
      );
      onPid?.(child.pid);
      const out: Buffer[] = [];
      let errorTail = "";
      /** Why it was stopped; the promise settles only once the process has exited. */
      let stopped: EngineError | null = null;
      let settled = false;
      // Sortformer hears 30 min in about 15 s on an M5; a minute and a tenth of the audio's length.
      const deadline = setTimeout(
        () => stop(new EngineError("deadline", "the diarizer took too long")),
        60_000 + (samples.length / 16_000) * 100,
      );
      const onAbort = () => stop(new EngineError("cancelled", "the request was cancelled"));
      signal?.addEventListener("abort", onAbort, { once: true });
      function stop(error: EngineError) {
        if (stopped !== null) return;
        stopped = error;
        child.kill("SIGKILL");
      }
      let grace: ReturnType<typeof setTimeout> | undefined;
      function settle(): boolean {
        if (settled) return true;
        settled = true;
        clearTimeout(deadline);
        clearTimeout(grace);
        signal?.removeEventListener("abort", onAbort);
        onPid?.(undefined);
        if (stopped === null) return false;
        reject(stopped);
        return true;
      }
      child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => {
        errorTail = (errorTail + chunk.toString("utf8")).slice(-500);
      });
      child.on("error", (error) => {
        // No process came: nothing to wait for.
        if (child.pid !== undefined) return;
        stopped ??= new EngineError("load_failed", "the diarizer did not start", { cause: error });
        settle();
      });
      // Exited, but `close` waits for its pipes: bounded, so no request hangs on them.
      child.on("exit", (code) => {
        grace = setTimeout(() => {
          if (settled) return;
          // What a leftover process still holds is ours no longer: closed, nothing read.
          child.stdout.removeAllListeners("data");
          child.stderr.removeAllListeners("data");
          child.stdout.destroy();
          child.stderr.destroy();
          child.stdin.destroy();
          stopped ??=
            code === 0
              ? new EngineError("crashed", "the diarizer's output never closed", {
                  reason: "diarizer-pipes",
                })
              : new EngineError("crashed", `the diarizer exited with ${code}`, {
                  reason: "diarizer-exit",
                });
          settle();
        }, closeGraceMs).unref();
      });
      child.on("close", (code) => {
        if (settle()) return;
        if (code !== 0) {
          reject(
            new EngineError("crashed", `the diarizer exited with ${code}: ${errorTail.trim()}`, {
              reason: "diarizer-exit",
            }),
          );
          return;
        }
        try {
          resolve(parseDiarization(Buffer.concat(out).toString("utf8")));
        } catch (error) {
          reject(error);
        }
      });
      // A pipe closed early (the process failed) surfaces as its exit, above.
      child.stdin.on("error", () => undefined);
      child.stdin.end(waveFile(samples));
    });
}

/** The longest piece one transcription request carries; a longer one is cut in equal parts. */
const MAX_PIECE_SECONDS = 120;

/** A piece shorter than this holds no word the engine could write. */
const MIN_PIECE_SECONDS = 0.2;

export interface LightEngineOptions {
  /** `light-qwen3-asr-1.7b` or `light-parakeet-tdt-0.6b-v3`: what the transcript names. */
  readonly manifest: EngineManifest;
  /** The engine that writes each piece's text, asked for neither speakers nor timestamps. */
  readonly text: AsrEngine;
  readonly diarize: Diarize;
  readonly diarizerSha256: string;
  /**
   * The text engine is this engine's alone (Qwen3-ASR): it is unloaded before
   * each diarization, so the two models never share memory. False: a shared
   * worker (Parakeet's), of which this engine only takes and gives back a hold.
   */
  readonly dedicated: boolean;
  /** The text engine's weights, which the transcript records as its model. */
  readonly textSha256: string;
  readonly resources: EngineResources;
}

/** The manifest of the light engine on top of `text`'s. */
export function lightManifest(text: EngineManifest): EngineManifest {
  return {
    id: `light-${text.id}`,
    version: "1",
    runtime: `${SPEECH_CPP_RUNTIME.name} ${SPEECH_CPP_RUNTIME.version}`,
    adapterClass: "product",
    stages: ["diarize", "asr"],
    artifacts: [
      { artifactId: DIARIZER_ARTIFACT.artifactId, version: DIARIZER_ARTIFACT.version },
      ...text.artifacts,
    ],
  };
}

/**
 * The light engine. Loaded means it holds its text engine; a dedicated one is
 * started only once the diarization is done, and stopped before the next.
 * The diarizer is a short process per request. It owns the cancellation of a
 * whole request: `unload` stops what runs, waits for the diarizer's process
 * and the text engine to be gone, and only then resolves. Speakers come with
 * the text, one per piece; no word times, so a segment is a piece and its
 * words carry none (`mapResult` keeps such a segment whole).
 */
export function createLightEngine(options: LightEngineOptions): AsrEngine {
  const { text, diarize, manifest, dedicated } = options;
  const capabilities: AsrCapabilities = {
    streaming: "none",
    nativeSpeakers: true,
    wordTimestamps: false,
    languages: text.capabilities.languages,
    maxRequestSeconds: 55 * 60,
    locality: "device",
  };
  let holding = false;
  /** One unload at a time: every caller waits for the same one. */
  let unloading: Promise<void> | null = null;
  /** Counts unloads, so a load that began before one never takes the hold back after it. */
  let unloads = 0;
  let diarizerPid: number | undefined;
  let active: { readonly controller: AbortController; readonly done: Promise<unknown> } | null =
    null;

  const cancelled = () => new EngineError("cancelled", "the request was cancelled");

  async function load(signal?: AbortSignal): Promise<{ readonly loadMs: number }> {
    if (unloading !== null) await unloading;
    if (holding) return { loadMs: 0 };
    const epoch = unloads;
    // A dedicated text engine starts after the diarization: holding it is enough.
    const loaded = dedicated ? { loadMs: 0 } : await text.load(signal);
    // An unload began meanwhile: it wins, and the hold stays given back.
    if (epoch !== unloads) throw cancelled();
    holding = true;
    return loaded;
  }

  function unload(): Promise<void> {
    if (unloading !== null) return unloading;
    unloads += 1;
    holding = false;
    unloading = (async () => {
      const running = active;
      if (running !== null) {
        running.controller.abort();
        await running.done;
      }
      await text.unload();
    })().finally(() => {
      unloading = null;
    });
    return unloading;
  }

  async function transcribe(request: AsrRequest, opts: TranscribeOptions = {}): Promise<AsrResult> {
    if (active !== null) throw new EngineError("rejected", "one request at a time");
    const controller = new AbortController();
    const forward = () => controller.abort();
    if (opts.signal?.aborted === true) controller.abort();
    opts.signal?.addEventListener("abort", forward, { once: true });
    const run = runRequest(request, opts, controller.signal);
    active = { controller, done: run.catch(() => undefined) };
    try {
      return await run;
    } finally {
      active = null;
      opts.signal?.removeEventListener("abort", forward);
    }
  }

  async function runRequest(
    request: AsrRequest,
    opts: TranscribeOptions,
    signal: AbortSignal,
  ): Promise<AsrResult> {
    const started = performance.now();
    const { samples } = request;
    const durationS = samples.length / 16_000;
    const report = (done: number) => opts.onProgress?.(Math.min(1, Math.max(0, done)));
    await load(signal);
    // Never both models at once: the text worker of the last request goes first.
    if (dedicated && text.state() !== "absent") await text.unload();
    if (signal.aborted) throw cancelled();
    // Sortformer is a small part of the time: its tenth of the bar.
    const turns = await diarize(samples, {
      signal,
      onPid: (pid) => {
        diarizerPid = pid;
      },
    });
    report(0.1);
    const regions =
      request.speech === undefined || request.speech.length === 0
        ? [{ start: 0, end: durationS }]
        : request.speech.map((stretch) => ({ start: stretch.startSec, end: stretch.endSec }));
    const voices = new Map<string, number>();
    const pieces = splitAtVoices(regions, turns, durationS).flatMap((piece) => {
      const length = piece.end - piece.start;
      if (length < MIN_PIECE_SECONDS) return [];
      const parts = Math.ceil(length / MAX_PIECE_SECONDS);
      return Array.from({ length: parts }, (_, i) => ({
        start: piece.start + (length * i) / parts,
        end: piece.start + (length * (i + 1)) / parts,
        speaker: piece.speaker,
      }));
    });
    const total = pieces.reduce((sum, piece) => sum + (piece.end - piece.start), 0);
    let done = 0;
    const segments: AsrSegment[] = [];
    for (const [i, piece] of pieces.entries()) {
      // Stopped by `unload`: no text engine is started again for this request.
      if (signal.aborted) throw cancelled();
      const from = Math.floor(piece.start * 16_000);
      const to = Math.min(samples.length, Math.ceil(piece.end * 16_000));
      const length = piece.end - piece.start;
      const result = await text.transcribe(
        {
          id: `${request.id}.${i + 1}`,
          samples: samples.subarray(from, to),
          sampleRate: 16_000,
          speakers: false,
          timestamps: false,
          ...(request.language === undefined ? {} : { language: request.language }),
        },
        {
          signal,
          onProgress: (fraction) => report(0.1 + (0.9 * (done + fraction * length)) / total),
        },
      );
      // Truncated text is never published: the scheduler halves the request.
      if (result.stop === "model_limit") {
        return { ...emptyResult(request, started), stop: "model_limit" };
      }
      done += length;
      const words = result.text.trim();
      if (words === "") continue;
      let speaker: number | null = null;
      if (piece.speaker !== "?") {
        speaker = voices.get(piece.speaker) ?? voices.size;
        voices.set(piece.speaker, speaker);
      }
      segments.push({ startSec: piece.start, endSec: piece.end, text: words, speaker, tokens: [] });
    }
    report(1);
    return {
      ...emptyResult(request, started),
      text: segments.map((segment) => segment.text).join(" "),
      segments,
    };
  }

  function emptyResult(request: AsrRequest, started: number): AsrResult {
    return {
      requestId: request.id,
      text: "",
      stop: "complete",
      segments: [],
      languages: [],
      provenance: {
        engineId: manifest.id,
        engineVersion: manifest.version,
        runtime: manifest.runtime,
        adapterClass: manifest.adapterClass,
        modelSha256: options.textSha256,
        config: { diarizer: options.diarizerSha256, split: "voices", minPieceSeconds: 0.5 },
      },
      metrics: {
        audioMs: Math.round((request.samples.length * 1000) / 16_000),
        computeMs: Math.round(performance.now() - started),
      },
    };
  }

  return {
    manifest,
    resources: options.resources,
    capabilities,
    // Its own hold, not the shared worker's: another user may keep that one
    // loaded. Unloading until its processes are gone, never absent before.
    state: () =>
      unloading !== null ? "unloading" : active !== null ? "busy" : holding ? "ready" : "absent",
    // The diarizer while it runs, then the text worker: core samples both.
    pid: () =>
      diarizerPid ?? (holding || active !== null || unloading !== null ? text.pid() : undefined),
    load,
    unload,
    transcribe,
  };
}
