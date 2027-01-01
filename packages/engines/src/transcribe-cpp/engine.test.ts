import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { EngineError, type AsrEngine, type AsrRequest } from "../contract.ts";
import { DICTATION_MODELS, dictationEngineFor } from "../dictation-models.ts";
import {
  COHERE_TRANSCRIBE_2_ARTIFACT,
  COHERE_TRANSCRIBE_2_NANO_ARTIFACT,
  COHERE_TRANSCRIBE_ARTIFACT,
  NEMOTRON_STREAMING_ARTIFACT,
  PARAKEET_ULTRA_ARTIFACT,
  PARAKEET_V3_ARTIFACT,
  WHISPER_TURBO_ARTIFACT,
  type CatalogArtifact,
} from "../models/catalog.ts";
import type { InstalledArtifact } from "../models/store.ts";
import { TRANSCRIBE_MODELS, createTranscribeEngine } from "./engine.ts";
import { TRANSCRIBE_CPP_RUNTIME } from "./runtime.ts";

// The transcribe.cpp engines against test/fake-speech-worker.ts: the same
// protocol as speech.cpp's, another runtime version.

const fakeWorker = resolve(import.meta.dirname, "../../test/fake-speech-worker.ts");
let dir: string;
const engines: AsrEngine[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sondine-transcribe-"));
});
afterEach(async () => {
  await Promise.all(engines.splice(0).map((engine) => engine.unload()));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function installed(artifact: CatalogArtifact): InstalledArtifact {
  const path = join(dir, `${artifact.artifactId}.gguf`);
  writeFileSync(path, "GGUF");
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
  artifact: CatalogArtifact,
  runtimeVersion: string = TRANSCRIBE_CPP_RUNTIME.version,
) {
  const log = join(dir, `${artifact.artifactId}-${engines.length}.jsonl`);
  const engine = createTranscribeEngine({
    transcribeBinary: process.execPath,
    executableArgs: [fakeWorker, "--log", log, "--runtime-version", runtimeVersion],
    artifact: installed(artifact),
    deadlines: { readyMs: 3_000, requestBaseMs: 3_000, cancelMs: 300, unloadGraceMs: 300 },
  });
  engines.push(engine);
  const entries = () =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  return { engine, entries };
}

const request = (extra: Partial<AsrRequest> = {}): AsrRequest => ({
  id: "dictation-1",
  samples: new Int16Array(16_000 * 3),
  sampleRate: 16000,
  speakers: false,
  timestamps: false,
  ...extra,
});

describe("transcribe.cpp engines", () => {
  it("runs each model's worker with its weights on the GPU and returns its text", async () => {
    for (const model of TRANSCRIBE_MODELS) {
      const { engine, entries } = engineFor(model.artifact);
      const result = await engine.transcribe(request({ language: "fr" }));
      expect(result.text).toBe("chunk 0 48000 samples.");
      expect(result.provenance).toMatchObject({
        engineId: model.artifact.artifactId,
        runtime: `transcribe.cpp ${TRANSCRIBE_CPP_RUNTIME.version}`,
        modelSha256: model.artifact.sha256,
        config: { device: "gpu", threads: 4, language: "fr" },
      });
      const [start] = entries();
      expect(start?.["argv"]).toEqual([
        "worker",
        join(dir, `${model.artifact.artifactId}.gguf`),
        "--device",
        "gpu",
        "--threads",
        "4",
      ]);
      const transcribe = entries().find((entry) => entry["event"] === "transcribe");
      expect(transcribe?.["message"]).toMatchObject({ language: "fr", timestamps: false });
    }
  });

  it("refuses a worker that reports another runtime", async () => {
    const { engine } = engineFor(NEMOTRON_STREAMING_ARTIFACT, "0.9.3");
    await expect(engine.load()).rejects.toMatchObject({ code: "load_failed" });
  });

  it("takes French and English on every model, and no language a model does not list", async () => {
    for (const model of TRANSCRIBE_MODELS) {
      expect(model.capabilities.languages).toEqual(expect.arrayContaining(["fr", "en"]));
      expect(model.capabilities.streaming).toBe("none");
      expect(model.capabilities.locality).toBe("device");
    }
    const { engine } = engineFor(COHERE_TRANSCRIBE_ARTIFACT);
    // Cohere Transcribe lists 14 languages; Russian is not one.
    await expect(engine.transcribe(request({ language: "ru" }))).rejects.toMatchObject({
      code: "rejected",
    });
    await expect(engine.transcribe(request({ timestamps: true }))).rejects.toBeInstanceOf(
      EngineError,
    );
  });

  it("pins transcribe.cpp to one revision and its notices to their hashes", () => {
    expect(TRANSCRIBE_CPP_RUNTIME.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(TRANSCRIBE_CPP_RUNTIME.workerProtocol).toBe(3);
    expect(TRANSCRIBE_CPP_RUNTIME.notices.map((notice) => notice.file)).toContain("LICENSE.txt");
    for (const notice of TRANSCRIBE_CPP_RUNTIME.notices) {
      expect(notice.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(notice.path.split("/")).not.toContain("..");
    }
  });

  it("refuses weights of another model or version", () => {
    expect(() =>
      createTranscribeEngine({
        transcribeBinary: "/x",
        artifact: installed(PARAKEET_ULTRA_ARTIFACT),
      }),
    ).toThrow(/not a model of transcribe\.cpp/);
    expect(() =>
      createTranscribeEngine({
        transcribeBinary: "/x",
        artifact: { ...installed(WHISPER_TURBO_ARTIFACT), sha256: "00".repeat(32) },
      }),
    ).toThrow(/not a model/);
  });
});

describe("dictation models", () => {
  it("lists Parakeet first, then the transcribe.cpp models, Cohere 03-2026 retired last", () => {
    expect(DICTATION_MODELS.map((model) => [model.artifactId, model.runtime])).toEqual([
      [PARAKEET_ULTRA_ARTIFACT.artifactId, "speech.cpp"],
      [COHERE_TRANSCRIBE_2_ARTIFACT.artifactId, "transcribe.cpp"],
      [NEMOTRON_STREAMING_ARTIFACT.artifactId, "transcribe.cpp"],
      [WHISPER_TURBO_ARTIFACT.artifactId, "transcribe.cpp"],
      [COHERE_TRANSCRIBE_2_NANO_ARTIFACT.artifactId, "transcribe.cpp"],
      [COHERE_TRANSCRIBE_ARTIFACT.artifactId, "transcribe.cpp"],
    ]);
    expect(
      DICTATION_MODELS.filter((model) => model.retired).map((model) => model.artifactId),
    ).toEqual([COHERE_TRANSCRIBE_ARTIFACT.artifactId]);
    expect(
      DICTATION_MODELS.filter((model) => model.highlight === "fewest-errors" && !model.retired).map(
        (model) => model.artifactId,
      ),
    ).toEqual([COHERE_TRANSCRIBE_2_ARTIFACT.artifactId]);
    for (const model of DICTATION_MODELS) {
      expect(model.sizeBytes).toBe(model.artifact.sizeBytes);
      expect(model.license.url).toMatch(/^https:\/\//);
    }
    expect(DICTATION_MODELS.find((model) => !model.detectsLanguage)?.artifactId).toBe(
      COHERE_TRANSCRIBE_ARTIFACT.artifactId,
    );
  });

  it("gives Parakeet's shared handle, never a second Parakeet worker", () => {
    const { engine: parakeet } = engineFor(NEMOTRON_STREAMING_ARTIFACT);
    expect(dictationEngineFor(PARAKEET_ULTRA_ARTIFACT.artifactId, { parakeet })).toBe(parakeet);
    expect(dictationEngineFor(PARAKEET_ULTRA_ARTIFACT.artifactId, {})).toBeNull();
    // A setting stored before Ultra: the same handle, which runs v3 until Ultra is there.
    expect(dictationEngineFor(PARAKEET_V3_ARTIFACT.artifactId, { parakeet })).toBe(parakeet);
  });

  it("builds a transcribe.cpp engine only with its worker and the verified model", () => {
    const whisper = installed(WHISPER_TURBO_ARTIFACT);
    const id = WHISPER_TURBO_ARTIFACT.artifactId;
    expect(dictationEngineFor(id, { installed: whisper })).toBeNull();
    expect(dictationEngineFor(id, { transcribeBinary: "/x" })).toBeNull();
    expect(
      dictationEngineFor(id, {
        transcribeBinary: "/x",
        installed: { ...whisper, version: "0000000" },
      }),
    ).toBeNull();
    expect(
      dictationEngineFor("whisper", { transcribeBinary: "/x", installed: whisper }),
    ).toBeNull();
    const engine = dictationEngineFor(id, { transcribeBinary: "/x", installed: whisper });
    expect(engine?.manifest.id).toBe(id);
    expect(engine?.state()).toBe("absent");
  });
});
