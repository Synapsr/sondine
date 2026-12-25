import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { takesWords, type AsrEngine, type AsrRequest } from "../contract.ts";
import type { Diarize, VoiceTurn } from "../diarize.ts";
import {
  DIARIZER_ARTIFACT,
  DICOW_Q5_ARTIFACT,
  DICOW_Q8_ARTIFACT,
  READABLE_MODEL_ARTIFACT,
  READABLE_VOCABULARY_ARTIFACT,
  type CatalogArtifact,
} from "../models/catalog.ts";
import type { InstalledArtifact } from "../models/store.ts";
import {
  createDicowNativeEngine,
  DICOW_NATIVE_CAPABILITIES,
  DICOW_Q5_RESOURCES,
  DICOW_Q8_RESOURCES,
  dicowArtifactFor,
  dicowArtifactsFor,
  dicowPromptWords,
  dicowTurns,
  type DicowTurn,
} from "./engine.ts";
import type { ReadableFiles } from "./readable.ts";
import { DICOW_NATIVE_RUNTIME } from "./runtime.ts";

// DiCoW on this Mac against test/fake-speech-worker.ts's `dicow` scenario,
// which answers as Sondine's worker does, and a diarization given by the
// test. No model runs.

const fakeWorker = resolve(import.meta.dirname, "../../test/fake-speech-worker.ts");
const fakeReadable = resolve(import.meta.dirname, "../../test/fake-readable.ts");
const fixtures = resolve(import.meta.dirname, "fixtures");
let dir: string;
const engines: AsrEngine[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sondine-dicow-"));
});
afterEach(async () => {
  await Promise.all(engines.splice(0).map((engine) => engine.unload()));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const turn = (speaker: string, start: number, end: number): VoiceTurn => ({ speaker, start, end });

function installed(artifact: CatalogArtifact): InstalledArtifact {
  const path = join(dir, `${artifact.artifactId}.bin`);
  writeFileSync(path, "ggml");
  return {
    artifactId: artifact.artifactId,
    version: artifact.version,
    dir,
    path,
    sizeBytes: artifact.sizeBytes,
    sha256: artifact.sha256,
    licenseId: artifact.license.id,
  };
}

function engineFor(
  diarize: Diarize,
  {
    scenario = "dicow",
    model = DICOW_Q8_ARTIFACT,
    readable,
  }: {
    scenario?: string;
    model?: CatalogArtifact;
    readable?: () => ReadableFiles | null;
  } = {},
): { engine: AsrEngine; entries: () => Record<string, unknown>[] } {
  const log = join(dir, `worker-${engines.length}-${Date.now()}.jsonl`);
  const engine = createDicowNativeEngine({
    dicowBinary: process.execPath,
    speechBinary: "/nonexistent/speech",
    executableArgs: [
      fakeWorker,
      "--scenario",
      scenario,
      "--log",
      log,
      "--runtime-version",
      DICOW_NATIVE_RUNTIME.version,
    ],
    model: installed(model),
    diarizer: installed(DIARIZER_ARTIFACT),
    deadlines: { readyMs: 3_000, requestBaseMs: 3_000, cancelMs: 300, unloadGraceMs: 300 },
    diarize,
    ...(readable === undefined ? {} : { readable }),
  });
  engines.push(engine);
  const entries = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>)
      : [];
  return { engine, entries };
}

const request = (seconds: number, id = "attempt-1-1"): AsrRequest => ({
  id,
  samples: new Int16Array(seconds * 16_000),
  sampleRate: 16_000,
  speakers: true,
  timestamps: true,
});

/**
 * The worker's own check of `turns` (native/dicow-worker/dicow-turns.c), on
 * a `transcribe` line: null when it takes them, else why not.
 */
function turnsRefusal(line: Record<string, unknown>, durationSec: number): string | null {
  if (!("turns" in line) || line["turns"] === null) return "missing";
  const turns = line["turns"];
  if (!Array.isArray(turns)) return "not-an-array";
  for (const item of turns) {
    if (!Array.isArray(item) || item.length !== 3) return "not-a-triple";
    const [speaker, start, end] = item as unknown[];
    if (typeof speaker !== "number" || typeof start !== "number" || typeof end !== "number") {
      return "not-numbers";
    }
    if (speaker < 0 || !Number.isInteger(speaker) || speaker >= 64) return "speaker";
    if (!(start >= 0) || !(end > start)) return "order";
    if (start >= durationSec || end > durationSec + 0.5) return "past-the-audio";
  }
  return null;
}

const lines = (name: string) =>
  readFileSync(join(fixtures, name), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

/** The fixtures' audio: one minute (FIXTURE_SECONDS in dicow-turns-test.c). */
const FIXTURE_SECONDS = 60;

describe("DiCoW's turns", () => {
  it("are taken as the golden fixtures say, the same rules the worker's own test reads", () => {
    for (const line of lines("transcribe-turns.jsonl")) {
      expect(turnsRefusal(line, FIXTURE_SECONDS), String(line["id"])).toBeNull();
    }
    for (const line of lines("transcribe-turns-invalid.jsonl")) {
      expect(turnsRefusal(line, FIXTURE_SECONDS), String(line["id"])).not.toBeNull();
    }
  });

  it("number the voices from 0 as they first speak, cut at the audio's end, and drop empty turns", () => {
    const made = dicowTurns(
      [
        turn("2", 5.2, 9.75),
        turn("1", 0, 2.5),
        turn("2", 2.1, 5),
        turn("1", 9, 12),
        turn("1", 61, 62),
      ],
      10,
    );
    expect(made).toEqual([
      [0, 0, 2.5],
      [1, 2.1, 5],
      [1, 5.2, 9.75],
      [0, 9, 10],
    ]);
    const line = { type: "transcribe", turns: made };
    expect(turnsRefusal(line, 10)).toBeNull();
    expect(dicowTurns([], 10)).toEqual([]);
  });

  it("refuses more voices than the worker takes", () => {
    const many = Array.from({ length: 65 }, (_, i) => turn(String(i), i * 0.1, i * 0.1 + 0.05));
    expect(() => dicowTurns(many, 60)).toThrow(/more than 64 voices/);
  });
});

/**
 * The worker's own check of `words` (native/dicow-worker/dicow-words.c), on a
 * `transcribe` line: null when it takes them, else why not.
 */
function wordsRefusal(line: Record<string, unknown>): string | null {
  if (!("words" in line)) return null;
  const words = line["words"];
  if (!Array.isArray(words)) return "not-an-array";
  if (words.length > 500) return "too-many";
  for (const word of words) {
    if (typeof word !== "string") return "not-a-string";
    const bytes = Buffer.byteLength(word, "utf8");
    if (bytes === 0 || bytes > 100) return "length";
  }
  return null;
}

describe("the user's words for DiCoW", () => {
  it("are taken as the golden fixtures say, the same rules the worker's own test reads", () => {
    for (const line of lines("transcribe-words.jsonl")) {
      expect(wordsRefusal(line), String(line["id"])).toBeNull();
      expect(turnsRefusal(line, FIXTURE_SECONDS), String(line["id"])).toBeNull();
    }
    for (const line of lines("transcribe-words-invalid.jsonl")) {
      const refused = wordsRefusal(line) ?? turnsRefusal(line, FIXTURE_SECONDS);
      expect(refused, String(line["id"])).not.toBeNull();
    }
  });

  it("go as the user writes them, a word all in lower case with a capital, each once", () => {
    expect(
      dicowPromptWords(["sondine", "iPhone", "Téo", " élodie ", "macOS", "sondine", "", "ß"]),
    ).toEqual(["Sondine", "iPhone", "Téo", "Élodie", "macOS", "SS"]);
    // Never longer than the worker takes: 100 bytes.
    expect(dicowPromptWords(["é".repeat(51), "é".repeat(50)])).toEqual([`É${"é".repeat(49)}`]);
    expect(dicowPromptWords(Array.from({ length: 600 }, (_, k) => `Word${k}`))).toHaveLength(500);
    for (const line of [{ words: dicowPromptWords(["sondine", "x".repeat(101)]) }]) {
      expect(wordsRefusal(line)).toBeNull();
    }
  });
});

describe("which DiCoW a Mac gets", () => {
  it("takes Q8_0 from 16 GB, Q5_0 below, and the diarizer with either", () => {
    // A 16 GB Mac reports a little under 16 GiB.
    expect(dicowArtifactFor(15.9 * 1024 ** 3)).toBe(DICOW_Q8_ARTIFACT);
    expect(dicowArtifactFor(32 * 1024 ** 3)).toBe(DICOW_Q8_ARTIFACT);
    expect(dicowArtifactFor(8 * 1024 ** 3)).toBe(DICOW_Q5_ARTIFACT);
    // Its capitals and punctuation's two files come in the same download.
    const readable = [READABLE_MODEL_ARTIFACT, READABLE_VOCABULARY_ARTIFACT];
    expect(dicowArtifactsFor(8 * 1024 ** 3)).toEqual([
      DICOW_Q5_ARTIFACT,
      DIARIZER_ARTIFACT,
      ...readable,
    ]);
    expect(dicowArtifactsFor(16 * 1024 ** 3)).toEqual([
      DICOW_Q8_ARTIFACT,
      DIARIZER_ARTIFACT,
      ...readable,
    ]);
  });
});

describe("DiCoW on this Mac", () => {
  it("diarizes, then gives the worker the turns, and keeps each voice and each word's time", async () => {
    const { engine, entries } = engineFor(() =>
      Promise.resolve([turn("4", 0, 2.5), turn("7", 2.1, 5), turn("4", 5.2, 9.75)]),
    );
    const progress: number[] = [];
    const result = await engine.transcribe(request(10), {
      onProgress: (done) => progress.push(done),
    });
    const sent = entries().find((entry) => entry["event"] === "transcribe")?.["message"];
    expect(sent).toEqual({
      type: "transcribe",
      id: "attempt-1-1",
      sample_rate: 16_000,
      timestamps: true,
      speakers: true,
      turns: [
        [0, 0, 2.5],
        [1, 2.1, 5],
        [0, 5.2, 9.75],
      ] satisfies DicowTurn[],
    });
    expect(result.segments.map((s) => [s.speaker, s.startSec, s.endSec, s.text])).toEqual([
      [0, 0, 2.5, "voice 0"],
      [1, 2.1, 5, "voice 1"],
      [0, 5.2, 9.75, "voice 0"],
    ]);
    expect(result.segments[0]?.tokens).toEqual([
      { startSec: 0, endSec: 1.25, text: "voice" },
      { startSec: 1.25, endSec: 2.5, text: " 0" },
    ]);
    expect(result.languages).toEqual(["fr"]);
    // The diarizer's tenth, then the worker's share.
    expect(progress).toEqual([0.1, 0.55, 1]);
  });

  it("names the Cloud's engine, this Mac's runtime, the weights' file and the loop guard's counts", async () => {
    const { engine } = engineFor(() => Promise.resolve([turn("0", 0, 3)]), {
      model: DICOW_Q5_ARTIFACT,
    });
    expect(engine.manifest).toMatchObject({
      id: "dicow-v3.3-large-nemotron-diar",
      runtime: "sondine-dicow-worker 2 (whisper.cpp 1.8.3)",
      stages: ["diarize", "asr"],
      artifacts: [
        { artifactId: DIARIZER_ARTIFACT.artifactId, version: DIARIZER_ARTIFACT.version },
        { artifactId: DICOW_Q5_ARTIFACT.artifactId, version: DICOW_Q5_ARTIFACT.version },
      ],
    });
    const result = await engine.transcribe(request(4));
    expect(result.provenance).toMatchObject({
      engineId: "dicow-v3.3-large-nemotron-diar",
      // No capitals and punctuation's model here: DiCoW's text as it is.
      runtime: "sondine-dicow-worker 2 (whisper.cpp 1.8.3), readable missing",
      modelSha256: DICOW_Q5_ARTIFACT.sha256,
      config: {
        diarizer: DIARIZER_ARTIFACT.sha256,
        quant: "q5_0",
        wordTimes: "dtw-large-v3-mid/1",
        guardRetried: 1,
        guardCut: 0,
        language: "auto",
      },
    });
  });

  it("gives the user's words in the transcribe message, never the arguments, and counts them in the run", async () => {
    const { engine, entries } = engineFor(() => Promise.resolve([turn("0", 0, 3)]));
    const result = await engine.transcribe({ ...request(4), words: ["sondine", "Localify"] });
    const sent = entries().find((entry) => entry["event"] === "transcribe")?.["message"];
    expect(sent).toMatchObject({ words: ["Sondine", "Localify"] });
    const argv = entries().find((entry) => entry["event"] === "start")?.["argv"];
    expect(JSON.stringify(argv)).not.toMatch(/Sondine|Localify/);
    expect(result.provenance.config).toMatchObject({
      words: "prompt/4",
      wordsGiven: 2,
      wordsKept: 2,
      wordsPromptTokens: 4,
      wordsAgain: 0,
      wordsLines: 0,
      wordsHollow: 1,
      wordsHollowKept: 1,
      wordsUncovered: 2,
      wordsUncoveredAdded: 1,
    });
    // The run says how many words, never which.
    expect(JSON.stringify(result.provenance)).not.toMatch(/Sondine|Localify/);
    // Without words, the message and the run are as before.
    const plain = await engine.transcribe(request(4, "attempt-1-2"));
    const second = entries().filter((entry) => entry["event"] === "transcribe")[1]?.["message"];
    expect(second).not.toHaveProperty("words");
    expect(plain.provenance.config).not.toHaveProperty("wordsGiven");
    const empty = await engine.transcribe({ ...request(4, "attempt-1-3"), words: [] });
    const third = entries().filter((entry) => entry["event"] === "transcribe")[2]?.["message"];
    expect(third).not.toHaveProperty("words");
    expect(empty.provenance.config).not.toHaveProperty("words");
  });

  it("writes capitals and punctuation once the worker is gone, its words and times kept", async () => {
    const log = join(dir, `readable-${Date.now()}.jsonl`);
    const readable = (): ReadableFiles => ({
      binary: process.execPath,
      executableArgs: [fakeReadable, "--log", log],
      model: installed(READABLE_MODEL_ARTIFACT),
      vocabulary: installed(READABLE_VOCABULARY_ARTIFACT),
    });
    const { engine, entries } = engineFor(
      () => Promise.resolve([turn("0", 0, 3), turn("1", 3.5, 5)]),
      { readable },
    );
    const result = await engine.transcribe(request(6));
    // The worker saw its stdin close: it was unloaded, not left beside the pass.
    expect(entries().map((entry) => entry["event"])).toContain("eof");
    expect(result.segments.map((segment) => segment.text)).toEqual(["Voice 0.", "Voice 1."]);
    expect(result.segments[0]?.tokens).toEqual([
      { startSec: 0, endSec: 1.5, text: "Voice" },
      { startSec: 1.5, endSec: 3, text: " 0." },
    ]);
    expect(result.text).toBe("Voice 0. Voice 1.");
    expect(result.provenance.runtime).toBe(
      "sondine-dicow-worker 2 (whisper.cpp 1.8.3), readable large",
    );
    const sent = JSON.parse(readFileSync(log, "utf8").trim()) as { request: unknown };
    expect(sent.request).toEqual({
      language: "fr",
      segments: [
        { speaker: 0, start: 0, end: 3, words: ["voice", "0"] },
        { speaker: 1, start: 3.5, end: 5, words: ["voice", "1"] },
      ],
    });
  });

  it("refuses an end without the loop guard's counts", async () => {
    const { engine } = engineFor(() => Promise.resolve([turn("0", 0, 3)]), {
      scenario: "dicow-no-guard",
    });
    await expect(engine.transcribe(request(4))).rejects.toMatchObject({
      code: "invalid_output",
      reason: "malformed-end",
    });
  });

  it("starts the worker only after the diarization, and stops it before the next one", async () => {
    let made: AsrEngine | undefined;
    const running: boolean[] = [];
    const { engine, entries } = engineFor(() => {
      const events = entries().map((entry) => entry["event"]);
      // Every worker started before has seen its stdin close.
      running.push(
        events.filter((event) => event === "start").length >
          events.filter((event) => event === "eof").length,
      );
      return Promise.resolve([turn("0", 0, 3)]);
    });
    made = engine;
    await made.load();
    expect(made.state()).toBe("ready");
    expect(entries()).toEqual([]);
    await made.transcribe(request(4, "a"));
    await made.transcribe(request(4, "b"));
    expect(running).toEqual([false, false]);
    expect(entries().filter((entry) => entry["event"] === "start")).toHaveLength(2);
  });

  it("stops its whole request on unload: the diarizer gone first, the worker never started", async () => {
    let exited = false;
    const { engine, entries } = engineFor(
      (_samples, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () =>
            // Its process takes a moment to exit; the request settles after.
            setTimeout(() => {
              exited = true;
              reject(new Error("cancelled"));
            }, 20),
          );
        }),
    );
    const running = engine.transcribe(request(4)).catch((error: unknown) => error);
    await new Promise((done) => setTimeout(done, 5));
    expect(engine.state()).toBe("busy");
    await engine.unload();
    expect(exited).toBe(true);
    expect(await running).toBeInstanceOf(Error);
    expect(engine.state()).toBe("absent");
    expect(entries()).toEqual([]);
  });

  it("samples the diarizer's process while it runs", async () => {
    let during: number | undefined;
    let made: AsrEngine | undefined;
    const { engine } = engineFor((_samples, options) => {
      options?.onPid?.(7);
      during = made?.pid();
      options?.onPid?.(undefined);
      return Promise.resolve([turn("0", 0, 3)]);
    });
    made = engine;
    await engine.transcribe(request(4));
    expect(during).toBe(7);
    expect(engine.pid()).toBeTypeOf("number");
    expect(engine.pid()).not.toBe(7);
  });

  it("speaks, times words, takes Whisper's languages and the user's words, and is never beside the journal's model", () => {
    expect(takesWords(DICOW_NATIVE_CAPABILITIES)).toBe(true);
    expect(DICOW_NATIVE_CAPABILITIES).toMatchObject({
      nativeSpeakers: true,
      wordTimestamps: true,
      locality: "device",
    });
    expect(DICOW_NATIVE_CAPABILITIES.languages).toHaveLength(100);
    for (const resources of [DICOW_Q8_RESOURCES, DICOW_Q5_RESOURCES]) {
      expect(resources).toMatchObject({ exclusive: true, tracesWhenWarm: false });
    }
  });

  it("refuses weights that are not DiCoW's, or a diarizer that is not the pinned one", () => {
    const options = {
      dicowBinary: process.execPath,
      speechBinary: "/nonexistent/speech",
      diarizer: installed(DIARIZER_ARTIFACT),
      model: installed(DICOW_Q8_ARTIFACT),
    };
    expect(() =>
      createDicowNativeEngine({ ...options, model: installed(DIARIZER_ARTIFACT) }),
    ).toThrow(/not a DiCoW model/);
    expect(() =>
      createDicowNativeEngine({ ...options, model: { ...options.model, sha256: "0".repeat(64) } }),
    ).toThrow(/is not/);
    expect(() =>
      createDicowNativeEngine({ ...options, diarizer: { ...options.diarizer, version: "0" } }),
    ).toThrow(/is not/);
  });
});
