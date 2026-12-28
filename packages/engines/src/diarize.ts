import { spawn } from "node:child_process";
import { awakeTimeout } from "./awake-timer.ts";
import { EngineError } from "./contract.ts";
import type { InstalledArtifact } from "./models/store.ts";

// Who speaks when, before DiCoW transcribes (ADR 067): speech.cpp's
// `speech diarize` with Nemotron 3 Diarization (a Streaming Sortformer of
// 99M parameters), one short process per request, never beside DiCoW's
// worker.

/** A voice's turn, seconds from the start of the audio. */
export interface VoiceTurn {
  readonly speaker: string;
  readonly start: number;
  readonly end: number;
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
 * How long after its process exited the diarizer's pipes may stay open (a
 * process it left holds them) before the request settles anyway.
 */
export const DIARIZER_CLOSE_GRACE_MS = 2_000;

/**
 * `speech diarize` on the audio, offline, one process per request. The audio
 * goes in on stdin as a WAVE file (`/dev/stdin`): the speech helper's sandbox
 * reads no file but the models (ADR 040's entitlements), and nothing is
 * written to disk. The process ends with the request, or is killed by its
 * own pid when the request is cancelled.
 */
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
      const deadline = awakeTimeout(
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
        deadline.clear();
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
