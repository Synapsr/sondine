import * as z from "zod";
import {
  EngineError,
  type AsrCapabilities,
  type AsrEngine,
  type AsrRequest,
  type AsrResult,
  type EngineManifest,
  type EngineResources,
  type TranscribeOptions,
} from "../contract.ts";
import { speechDiarizer, type Diarize, type VoiceTurn } from "../diarize.ts";
import { DICOW_LANGUAGES, DICOW_MANIFEST } from "../dicow.ts";
import {
  DIARIZER_ARTIFACT,
  DICOW_Q5_ARTIFACT,
  DICOW_Q8_ARTIFACT,
  type CatalogArtifact,
} from "../models/catalog.ts";
import { spaceAfterMarks } from "../mark-spacing.ts";
import type { InstalledArtifact } from "../models/store.ts";
import type { RecognitionEnd } from "../speech-cpp/messages.ts";
import { assertNoWorkerProcess } from "../speech-cpp/stale-worker.ts";
import {
  createSpeechWorkerEngine,
  type SpeechWorkerDeadlines,
  type SpeechWorkerExit,
} from "../speech-cpp/worker-engine.ts";
import { makeReadable, READABLE_ARTIFACTS, type ReadableFiles } from "./readable.ts";
import { DICOW_NATIVE_RUNTIME } from "./runtime.ts";

// DiCoW on this Mac (ADR 067): speech.cpp's `speech diarize` finds who
// speaks when, then Sondine's DiCoW worker (« Sondine DiCoW.app », whisper.cpp
// and Sondine's patch) transcribes each voice with those turns as they are.
// The diarizer is a short process per request; the worker starts once the
// turns are in and stops before the next diarization, so the two models
// never share memory. Then `sondine-readable` writes capitals and
// punctuation over DiCoW's words (readable.ts), the worker gone first.

/** The worker's revision (`WORKER_REVISION` in native/dicow-worker), which the transcript names. */
const WORKER_REVISION = "2";

/** How the worker times words (its `ready`'s `word_times`), kept in each run's `engine_config`. */
export const DICOW_WORD_TIMES = "dtw-large-v3-mid/1";

/** The quantizations of DiCoW's GGML weights, one artifact each. */
export type DicowQuant = "q8_0" | "q5_0";

const QUANTS: readonly { readonly artifact: CatalogArtifact; readonly quant: DicowQuant }[] = [
  { artifact: DICOW_Q8_ARTIFACT, quant: "q8_0" },
  { artifact: DICOW_Q5_ARTIFACT, quant: "q5_0" },
];

/** The Cloud engine's id (the same pipeline), with this Mac's runtime and both files. */
export function dicowNativeManifest(model: CatalogArtifact): EngineManifest {
  return {
    id: DICOW_MANIFEST.id,
    version: "1",
    runtime: `${DICOW_NATIVE_RUNTIME.executable} ${WORKER_REVISION} (${DICOW_NATIVE_RUNTIME.name} ${DICOW_NATIVE_RUNTIME.version})`,
    adapterClass: "product",
    stages: ["diarize", "asr"],
    artifacts: [
      { artifactId: DIARIZER_ARTIFACT.artifactId, version: DIARIZER_ARTIFACT.version },
      { artifactId: model.artifactId, version: model.version },
    ],
  };
}

/** The words a `transcribe` message carries at most, each of 1 to 100 bytes (`dicow-words.h`). */
const MAX_WORDS = 500;
const MAX_WORD_BYTES = 100;

/**
 * Whisper large-v3's 99 languages, one per request; word times by DTW; the
 * user's words as its prompt (ADR 067 « The user's words »).
 */
export const DICOW_NATIVE_CAPABILITIES: AsrCapabilities = {
  streaming: "none",
  nativeSpeakers: true,
  wordTimestamps: true,
  languages: DICOW_LANGUAGES,
  maxRequestSeconds: 55 * 60,
  locality: "device",
  words: { max: MAX_WORDS },
};

/**
 * The user's words as the worker's prompt takes them, in their order: a word
 * written all in lower case gets a capital first letter (DiCoW, told
 * « sondine », wrote the whole text in lower case on the study's lists), one
 * with a capital stays as written (« iPhone »). Only the prompt: what the
 * transcript writes is the user's spelling again, by `vocabulary/4`. A word
 * longer than the worker takes, or given twice, is left out.
 */
export function dicowPromptWords(words: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of words) {
    const word = raw.trim();
    const bytes = Buffer.byteLength(word, "utf8");
    if (bytes === 0 || bytes > MAX_WORD_BYTES || seen.has(word)) continue;
    seen.add(word);
    const first = word.codePointAt(0) ?? 0;
    const head = String.fromCodePoint(first);
    out.push(word === word.toLowerCase() ? head.toUpperCase() + word.slice(head.length) : word);
    if (out.length === MAX_WORDS) break;
  }
  return out;
}

/**
 * The worker's wired memory on an M2 of 16 GB, rounded up: 2.8 GB for Q8_0
 * (2.75 measured), 2.2 GB for Q5_0 (2.19), and 0.9 GB more for each hour of
 * sound (about 0.85), as ADR 067 and `bench/results/dicow-speed-2026-12-22.md`
 * give them. The diarizer (0.58 GB) runs before the
 * worker, never beside it. Never beside the journal's model (`exclusive`,
 * ADR 028), and each request starts the worker again after its diarization,
 * so no trace runs on it. Light enough to start while the Mac is in use, on
 * power, outside a call or a dictation (`in-use`, Téo, 2026-12-22).
 */
const dicowResources = (peakBytesBase: number): EngineResources => ({
  peakBytesBase,
  peakBytesPerAudioHour: 900_000_000,
  // About 2 s to load Q8_0.
  coldLoadMs: 3_000,
  unloadLatencyMs: 1_000,
  computeUnits: ["gpu"],
  exclusive: true,
  tracesWhenWarm: false,
  automaticStart: "in-use",
});

export const DICOW_Q8_RESOURCES: EngineResources = dicowResources(2_800_000_000);
export const DICOW_Q5_RESOURCES: EngineResources = dicowResources(2_200_000_000);

/** The file a Mac of `memoryBytes` needs (ADR 067): Q8_0 from 16 GB, Q5_0 below. */
export const dicowArtifactFor = (memoryBytes: number): CatalogArtifact =>
  // 16 GB Macs report a little under 16 GiB of `totalmem()`: a margin of 1 GiB (ADR 062).
  memoryBytes >= DICOW_Q8_ARTIFACT.minimumMemoryBytes - 1024 ** 3
    ? DICOW_Q8_ARTIFACT
    : DICOW_Q5_ARTIFACT;

/**
 * The models DiCoW asks for on a Mac of `memoryBytes`, downloaded together:
 * its weights, the diarizer, and the model of its capitals and punctuation.
 * The engine runs without the last two files (`readable missing`).
 */
export const dicowArtifactsFor = (memoryBytes: number): readonly CatalogArtifact[] => [
  dicowArtifactFor(memoryBytes),
  DIARIZER_ARTIFACT,
  ...READABLE_ARTIFACTS,
];

/** A turn as the worker's `transcribe` takes it: `[speaker, start, end]`, seconds. */
export type DicowTurn = readonly [speaker: number, start: number, end: number];

/** The worker's limit on voices (`DICOW_MAX_SPEAKERS`). */
const MAX_VOICES = 64;

/**
 * The diarizer's turns as the worker takes them: voices numbered from 0 in
 * the order they first speak, each turn cut at the end of the audio, and a
 * turn left with nothing in the audio dropped.
 */
export function dicowTurns(turns: readonly VoiceTurn[], durationSec: number): DicowTurn[] {
  const voices = new Map<string, number>();
  const result: DicowTurn[] = [];
  for (const turn of turns.toSorted((a, b) => a.start - b.start || a.end - b.end)) {
    const start = Math.max(0, turn.start);
    const end = Math.min(durationSec, turn.end);
    if (!(end > start)) continue;
    let voice = voices.get(turn.speaker);
    if (voice === undefined) {
      voice = voices.size;
      if (voice >= MAX_VOICES) {
        throw new EngineError(
          "invalid_output",
          `the diarizer heard more than ${MAX_VOICES} voices`,
          {
            reason: "too-many-voices",
          },
        );
      }
      voices.set(turn.speaker, voice);
    }
    result.push([voice, start, end]);
  }
  return result;
}

/** What the worker's `end` says of its loop guard (ADR 067): counts, never text or times. */
const GuardEnd = z.looseObject({
  guard: z.looseObject({ retried: z.int().min(0), cut: z.int().min(0) }),
  // What the user's words did, when the request had some: counts, never a word.
  words: z
    .looseObject({
      method: z.string().regex(/^[a-z]+\/\d+$/),
      given: z.int().min(0),
      kept: z.int().min(0),
      prompt_tokens: z.int().min(0),
      again: z.int().min(0),
      lines: z.int().min(0),
      hollow: z.int().min(0),
      hollow_kept: z.int().min(0),
      uncovered: z.int().min(0),
      uncovered_added: z.int().min(0),
    })
    .optional(),
});

/** The run's `engine_config` beyond the worker's own options (ADR 067 « Provenance »). */
export function dicowConfig(
  end: RecognitionEnd,
  diarizerSha256: string,
  quant: DicowQuant,
): Readonly<Record<string, string | number | boolean>> {
  const parsed = GuardEnd.safeParse(end);
  if (!parsed.success) {
    throw new EngineError("invalid_output", "the DiCoW worker's end has no loop guard counts", {
      reason: "malformed-end",
    });
  }
  const words = parsed.data.words;
  return {
    diarizer: diarizerSha256,
    quant,
    wordTimes: DICOW_WORD_TIMES,
    guardRetried: parsed.data.guard.retried,
    guardCut: parsed.data.guard.cut,
    // How many of the user's words it heard, and by which method; never which.
    ...(words === undefined
      ? {}
      : {
          words: words.method,
          wordsGiven: words.given,
          wordsKept: words.kept,
          wordsPromptTokens: words.prompt_tokens,
          wordsAgain: words.again,
          wordsLines: words.lines,
          wordsHollow: words.hollow,
          wordsHollowKept: words.hollow_kept,
          wordsUncovered: words.uncovered,
          wordsUncoveredAdded: words.uncovered_added,
        }),
  };
}

const cancelled = () => new EngineError("cancelled", "the request was cancelled");

export interface DicowPassOptions {
  readonly manifest: EngineManifest;
  readonly resources: EngineResources;
  /** DiCoW's worker, which this engine starts after each diarization and stops before the next. */
  readonly worker: AsrEngine;
  readonly diarize: Diarize;
  /** Gives a request's turns to the worker's next `transcribe` message. */
  readonly giveTurns: (requestId: string, turns: readonly DicowTurn[]) => void;
  /** The capitals and punctuation's helper and files, read at each request; null or absent: `readable missing`. */
  readonly readable?: () => ReadableFiles | null;
}

/**
 * The diarization, then DiCoW. Loaded means it holds its worker, which it
 * starts only once the turns are in. It owns the cancellation of a whole
 * request: `unload` stops what runs, waits for the diarizer's process and the
 * worker to be gone, and only then resolves.
 */
export function createDicowPass(options: DicowPassOptions): AsrEngine {
  const { worker, diarize, manifest } = options;
  let holding = false;
  /** One unload at a time: every caller waits for the same one. */
  let unloading: Promise<void> | null = null;
  let diarizerPid: number | undefined;
  let readablePid: number | undefined;
  let active: { readonly controller: AbortController; readonly done: Promise<unknown> } | null =
    null;

  async function load(): Promise<{ readonly loadMs: number }> {
    // The worker starts after the diarization: holding it is enough.
    if (unloading !== null) await unloading;
    holding = true;
    return { loadMs: 0 };
  }

  function unload(): Promise<void> {
    if (unloading !== null) return unloading;
    holding = false;
    unloading = (async () => {
      const running = active;
      if (running !== null) {
        running.controller.abort();
        await running.done;
      }
      await worker.unload();
    })().finally(() => {
      unloading = null;
    });
    return unloading;
  }

  async function runRequest(
    request: AsrRequest,
    opts: TranscribeOptions,
    signal: AbortSignal,
  ): Promise<AsrResult> {
    const report = (done: number) => opts.onProgress?.(Math.min(1, Math.max(0, done)));
    await load();
    // Never both models at once: the worker of the last request goes first.
    if (worker.state() !== "absent") await worker.unload();
    if (signal.aborted) throw cancelled();
    const turns = await diarize(request.samples, {
      signal,
      onPid: (pid) => {
        diarizerPid = pid;
      },
    });
    // The diarizer is a small part of the time: its tenth of the bar.
    report(0.1);
    // Stopped by `unload`: no worker is started for this request.
    if (signal.aborted) throw cancelled();
    options.giveTurns(request.id, dicowTurns(turns, request.samples.length / 16_000));
    const result = await worker.transcribe(request, {
      signal,
      onProgress: (fraction) => report(0.1 + 0.9 * fraction),
    });
    const readable = await makeReadable(result, {
      files: options.readable?.() ?? null,
      // The one DiCoW used: the request's, or the one it detected.
      language: result.languages[0] ?? request.language,
      signal,
      onPid: (pid) => {
        readablePid = pid;
      },
      // Never beside DiCoW's worker, which the next request would stop anyway.
      beforeRun: () => worker.unload(),
    });
    return spaceAfterMarks(readable).result;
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

  return {
    manifest,
    resources: options.resources,
    capabilities: worker.capabilities,
    // Unloading until its processes are gone, never absent before.
    state: () =>
      unloading !== null ? "unloading" : active !== null ? "busy" : holding ? "ready" : "absent",
    // The diarizer while it runs, then the worker, then sondine-readable: core samples each.
    pid: () =>
      diarizerPid ??
      readablePid ??
      (holding || active !== null || unloading !== null ? worker.pid() : undefined),
    load,
    unload,
    transcribe,
  };
}

function checkArtifact(artifact: InstalledArtifact, expected: CatalogArtifact): void {
  if (
    artifact.artifactId !== expected.artifactId ||
    artifact.version !== expected.version ||
    artifact.sha256 !== expected.sha256
  ) {
    throw new Error(
      `${artifact.artifactId}@${artifact.version} is not ${expected.artifactId}@${expected.version}`,
    );
  }
}

export interface DicowNativeOptions {
  /** Sondine DiCoW.app's worker (main's `dicowExecutable()`). */
  readonly dicowBinary: string;
  /** speech.cpp, for `speech diarize`. */
  readonly speechBinary: string;
  /** From `verifyArtifact`: DiCoW's Q8_0 or Q5_0 weights. */
  readonly model: InstalledArtifact;
  readonly diarizer: InstalledArtifact;
  readonly deadlines?: Partial<SpeechWorkerDeadlines>;
  readonly onExit?: (exit: SpeechWorkerExit) => void;
  /** Tests: arguments before `worker` (a Node script run by `process.execPath`). */
  readonly executableArgs?: readonly string[];
  /** Tests: the diarization; `speech diarize` by default. */
  readonly diarize?: Diarize;
  /** The capitals and punctuation's helper and files, read at each request; absent: `readable missing`. */
  readonly readable?: () => ReadableFiles | null;
}

/** DiCoW on this Mac, on the weights `model` names. */
export function createDicowNativeEngine(options: DicowNativeOptions): AsrEngine {
  const { model, diarizer } = options;
  const known = QUANTS.find((each) => each.artifact.artifactId === model.artifactId);
  if (known === undefined) throw new Error(`${model.artifactId} is not a DiCoW model`);
  checkArtifact(model, known.artifact);
  checkArtifact(diarizer, DIARIZER_ARTIFACT);
  const manifest = dicowNativeManifest(known.artifact);
  const resources = known.quant === "q8_0" ? DICOW_Q8_RESOURCES : DICOW_Q5_RESOURCES;
  /** The turns of the request the worker is about to be given; one request at a time. */
  let turns: { readonly id: string; readonly turns: readonly DicowTurn[] } | null = null;
  const worker = createSpeechWorkerEngine({
    manifest,
    capabilities: DICOW_NATIVE_CAPABILITIES,
    resources,
    executable: options.dicowBinary,
    ...(options.executableArgs === undefined ? {} : { executableArgs: options.executableArgs }),
    weights: model.path,
    modelSha256: model.sha256,
    runtimeVersion: DICOW_NATIVE_RUNTIME.version,
    device: "gpu",
    threads: 4,
    ...(options.deadlines === undefined ? {} : { deadlines: options.deadlines }),
    ...(options.onExit === undefined ? {} : { onExit: options.onExit }),
    beforeSpawn: () => assertNoWorkerProcess(options.dicowBinary, model.path),
    // Never a request without its own turns: it would transcribe nobody.
    transcribeMembers: (request) => {
      if (turns?.id !== request.id) {
        throw new EngineError("rejected", `no turns for request ${request.id}`, {
          reason: "bad-request",
        });
      }
      // The user's words as its prompt, in the same message: never in the process's arguments.
      const words = dicowPromptWords(request.words ?? []);
      return words.length === 0 ? { turns: turns.turns } : { turns: turns.turns, words };
    },
    endConfig: (end) => dicowConfig(end, diarizer.sha256, known.quant),
  });
  return createDicowPass({
    manifest,
    resources,
    worker,
    diarize: options.diarize ?? speechDiarizer(options.speechBinary, diarizer),
    giveTurns: (id, given) => {
      turns = { id, turns: given };
    },
    ...(options.readable === undefined ? {} : { readable: options.readable }),
  });
}
