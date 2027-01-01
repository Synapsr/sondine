import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { createJsonLinesDecoder } from "@sondine/protocol";
import { z } from "zod";
import { awakeTimeout } from "../awake-timer.ts";
import { EngineError } from "../contract.ts";
import type { InstalledArtifact } from "../models/store.ts";
import { ReadyMessage } from "../speech-cpp/messages.ts";
import { SPEECH_CPP_RUNTIME } from "../speech-cpp/runtime.ts";
import { assertNoWorkerProcess } from "../speech-cpp/stale-worker.ts";

// Who is speaking, as it is said (ADR 068): Sondine's own worker on
// speech.cpp's library (native/live-worker), one process, a stream per
// conversation heard. What it knows of a voice lives in that process only;
// `stop` ends it, and every voice with it. One piece at a time: the next goes
// once the last one is answered, so a caller that stops feeding holds back
// nothing but the piece under way.

/** What a stream settled with one more piece: seconds since its start, voices from 0. */
export interface Heard {
  /** Before it, every segment has been given. */
  readonly settled: number;
  /** Final segments since the last piece, in the order they ended. */
  readonly segments: readonly {
    readonly start: number;
    readonly end: number;
    readonly voice: number;
  }[];
  /** Who speaks past `settled`, and since when. */
  readonly speaking: readonly { readonly start: number; readonly voice: number }[];
}

export interface LiveDiarizer {
  /** Feeds a stream 16 kHz PCM, at most 10 s at once; starts the worker, and the stream, when needed. */
  push(stream: string, samples: Int16Array): Promise<Heard>;
  /** Forgets one stream and its voices; the worker goes on. */
  forget(stream: string): void;
  /** Ends the worker at once, and every voice it knew; resolves when it is gone. */
  stop(): Promise<void>;
  readonly pid: () => number | undefined;
}

export interface LiveDiarizerDeadlines {
  /** Spawn to `ready`: the load, and the GPU's warmup. */
  readonly readyMs: number;
  /** One piece's answer; measured under 0.5 s on a busy M2. */
  readonly pushMs: number;
}

const DEADLINES: LiveDiarizerDeadlines = { readyMs: 30_000, pushMs: 5_000 };
const MAX_LINE_BYTES = 1024 * 1024;
export const MAX_PUSH_SAMPLES = 160_000;

const Line = z.looseObject({ type: z.string() });
const HeardMessage = z.looseObject({
  id: z.string(),
  seq: z.int(),
  settled: z.number(),
  segments: z.array(z.tuple([z.number(), z.number(), z.int()])),
  speaking: z.array(z.tuple([z.number(), z.int()])),
});

export interface LiveDiarizerOptions {
  /** `sondine-live`; packaged: `Contents/Helpers/Sondine Live.app/Contents/MacOS/sondine-live`. */
  readonly liveBinary: string;
  readonly artifact: InstalledArtifact;
  /** Arguments before `worker`; tests run a Node script through `process.execPath`. */
  readonly executableArgs?: readonly string[];
  readonly deadlines?: Partial<LiveDiarizerDeadlines>;
  /** Every exit nobody asked for, for core's log. */
  readonly onCrash?: (how: string) => void;
}

interface Worker {
  readonly child: ChildProcessWithoutNullStreams;
  readonly closed: Promise<void>;
  /** The next piece's place, by stream. */
  readonly next: Map<string, number>;
  stopped: boolean;
  done: boolean;
}

interface Waiting {
  readonly stream: string;
  readonly seq: number;
  readonly resolve: (heard: Heard) => void;
  readonly reject: (error: EngineError) => void;
}

export function createLiveDiarizer(options: LiveDiarizerOptions): LiveDiarizer {
  const deadlines = { ...DEADLINES, ...options.deadlines };
  let worker: Worker | null = null;
  let starting: Promise<Worker> | null = null;
  let gone: Promise<void> = Promise.resolve();
  let waiting: Waiting | null = null;
  let onReady: ((error: EngineError | null) => void) | null = null;
  /** Bumped by `stop`: a start still under way gives up. */
  let epoch = 0;
  let turn: Promise<unknown> = Promise.resolve();

  function fail(target: Worker, error: EngineError): void {
    target.child.kill("SIGKILL");
    if (worker === target) worker = null;
    onReady?.(error);
    const pending = waiting;
    waiting = null;
    pending?.reject(error);
  }

  function onLine(target: Worker, line: z.output<typeof Line>): void {
    if (worker !== target) return;
    if (line.type === "ready") {
      const ready = ReadyMessage.safeParse(line);
      const expected =
        ready.success &&
        ready.data.protocol === SPEECH_CPP_RUNTIME.workerProtocol &&
        ready.data.version === SPEECH_CPP_RUNTIME.version;
      if (expected) onReady?.(null);
      else fail(target, new EngineError("protocol", "the live worker is not the one expected"));
      return;
    }
    if (line.type === "heard") {
      const heard = HeardMessage.safeParse(line);
      // A stream forgotten meanwhile: its last answer concerns nobody.
      if (heard.success && waiting !== null && heard.data.id !== waiting.stream) return;
      if (!heard.success || waiting === null || heard.data.seq !== waiting.seq) {
        fail(target, new EngineError("protocol", "the live worker answered out of turn"));
        return;
      }
      const pending = waiting;
      waiting = null;
      pending.resolve({
        settled: heard.data.settled,
        segments: heard.data.segments.map(([start, end, voice]) => ({ start, end, voice })),
        speaking: heard.data.speaking.map(([start, voice]) => ({ start, voice })),
      });
      return;
    }
    if (line.type === "error" || line.type === "fatal") {
      // Fatal before `ready`: the weights were refused, and would be again.
      const code = line.type === "fatal" && onReady !== null ? "load_failed" : "crashed";
      fail(target, new EngineError(code, `the live worker refused (${line.type})`));
    }
  }

  async function start(): Promise<Worker> {
    const mine = epoch;
    await gone;
    await access(options.artifact.path, constants.R_OK).catch(() => {
      throw new EngineError("load_failed", "no readable diarization weights");
    });
    // ADR 016's rule, here too: never two at once, whoever started the other.
    await assertNoWorkerProcess(options.liveBinary, options.artifact.path);
    if (mine !== epoch) throw new EngineError("cancelled", "stopped while starting");
    const child = spawn(
      options.liveBinary,
      [...(options.executableArgs ?? []), "worker", options.artifact.path, "--device", "gpu"],
      {
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
          HOME: process.env.HOME ?? homedir(),
          ...(process.env.TMPDIR === undefined ? {} : { TMPDIR: process.env.TMPDIR }),
          SPEECH_NO_UPDATE_CHECK: "1",
        },
      },
    );
    const closed = Promise.withResolvers<void>();
    const target: Worker = {
      child,
      closed: closed.promise,
      next: new Map(),
      stopped: false,
      done: false,
    };
    worker = target;
    gone = closed.promise;
    const decoder = createJsonLinesDecoder(Line, { maxLineBytes: MAX_LINE_BYTES });
    child.stdout.on("data", (chunk: Buffer) => {
      for (const result of decoder.push(chunk)) {
        if (result.ok) onLine(target, result.value);
        else fail(target, new EngineError("protocol", "the live worker wrote no message"));
      }
    });
    // Drained, never kept: nothing it writes there is ours to read.
    child.stderr.resume();
    child.stdin.on("error", () => undefined);
    const ended = (how: string) => {
      if (target.done) return;
      target.done = true;
      if (!target.stopped) {
        options.onCrash?.(how);
        fail(target, new EngineError("crashed", `the live worker ended (${how})`));
      }
      closed.resolve();
    };
    child.on("error", () => {
      if (child.pid === undefined) ended("spawn");
    });
    child.on("close", (code, signal) => ended(signal ?? `exit ${code ?? "?"}`));
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = awakeTimeout(
          () => fail(target, new EngineError("deadline", "the live worker did not start in time")),
          deadlines.readyMs,
        );
        onReady = (error) => {
          timer.clear();
          onReady = null;
          if (error === null) resolve();
          else reject(error);
        };
      });
    } catch (error) {
      await target.closed;
      throw error;
    }
    return target;
  }

  async function ready(): Promise<Worker> {
    if (starting !== null) return starting;
    if (worker !== null) return worker;
    const started = start();
    starting = started;
    try {
      return await started;
    } finally {
      if (starting === started) starting = null;
    }
  }

  async function pushNow(stream: string, samples: Int16Array): Promise<Heard> {
    if (samples.length === 0 || samples.length > MAX_PUSH_SAMPLES) {
      throw new EngineError("rejected", "a piece is up to 10 s of audio");
    }
    const target = await ready();
    const seq = target.next.get(stream) ?? 0;
    target.next.set(stream, seq + 1);
    const timer = awakeTimeout(
      () => fail(target, new EngineError("deadline", "the live worker took too long")),
      deadlines.pushMs,
    );
    try {
      return await new Promise<Heard>((resolve, reject) => {
        if (worker !== target) {
          reject(new EngineError("cancelled", "stopped"));
          return;
        }
        waiting = { stream, seq, resolve, reject };
        const pcm = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
        target.child.stdin.write(
          `${JSON.stringify({ type: "chunk", id: stream, seq, pcm: pcm.toString("base64") })}\n`,
        );
      });
    } finally {
      timer.clear();
    }
  }

  return {
    pid: () => worker?.child.pid,
    push(stream, samples) {
      const mine = epoch;
      const pushed = turn.then(() => {
        if (mine !== epoch) throw new EngineError("cancelled", "stopped");
        return pushNow(stream, samples);
      });
      turn = pushed.catch(() => undefined);
      return pushed;
    },
    forget(stream) {
      const target = worker;
      if (target === null || !target.next.delete(stream)) return;
      if (waiting?.stream === stream) {
        const pending = waiting;
        waiting = null;
        pending.reject(new EngineError("cancelled", "the stream was forgotten"));
      }
      target.child.stdin.write(`${JSON.stringify({ type: "cancel", id: stream })}\n`);
    },
    async stop() {
      epoch += 1;
      starting = null;
      const target = worker;
      if (target !== null) {
        target.stopped = true;
        fail(target, new EngineError("cancelled", "stopped"));
      }
      await gone;
    },
  };
}
