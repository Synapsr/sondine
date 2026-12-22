import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createDicowEngine,
  DIARIZER_ARTIFACT,
  DICOW_CAPABILITIES,
  DICOW_MANIFEST,
  DICOW_MODEL_SHA256,
  DICOW_RUNTIME,
  READABLE_FAILED,
  READABLE_MODELS,
  readableSizeOf,
} from "./index.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sondine-dicow-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("dicow engine", () => {
  it("exposes 99 languages, native speakers, word timestamps and a 64-hex pinned sha256", () => {
    expect(DICOW_CAPABILITIES.nativeSpeakers).toBe(true);
    expect(DICOW_CAPABILITIES.wordTimestamps).toBe(true);
    expect(DICOW_CAPABILITIES.languages.length).toBeGreaterThanOrEqual(99);
    expect(DICOW_CAPABILITIES.languages).toContain("fr");
    expect(DICOW_CAPABILITIES.languages).toContain("en");
    expect(DICOW_MODEL_SHA256).toMatch(/^[0-9a-f]{64}$/u);
  });

  it("refuses a diarizer artifact whose sha256 does not match DIARIZER_ARTIFACT", () => {
    expect(() =>
      createDicowEngine({
        executable: process.execPath,
        speechBinary: "/bin/true",
        diarizer: {
          artifactId: DIARIZER_ARTIFACT.artifactId,
          version: DIARIZER_ARTIFACT.version,
          dir,
          path: join(dir, "diarizer.gguf"),
          sha256: "0".repeat(64),
          sizeBytes: 1,
          licenseId: DIARIZER_ARTIFACT.license.id,
        },
      }),
    ).toThrow(/is not/u);
  });

  it("knows the two models that write marks by both their files, and no mix of them", () => {
    const { large, small } = READABLE_MODELS;
    expect(readableSizeOf(large.modelSha256, large.vocabularySha256)).toBe("large");
    expect(readableSizeOf(small.modelSha256, small.vocabularySha256)).toBe("small");
    expect(readableSizeOf(large.modelSha256, small.vocabularySha256)).toBeNull();
  });

  it("drives a protocol-3 worker end to end and stamps DiCoW provenance", async () => {
    const weights = join(dir, "diarizer.gguf");
    writeFileSync(weights, "stub");
    const fakeWorker = join(dir, "fake-dicow-worker.mjs");
    writeFileSync(
      fakeWorker,
      `
import { createInterface } from "node:readline";
const write = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
write({ type: "ready", protocol: ${DICOW_RUNTIME.workerProtocol}, version: "${DICOW_RUNTIME.version}" });
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.type === "transcribe") {
    write({ type: "progress", id: msg.id, done: 0.5 });
    write({
      type: "end",
      id: msg.id,
      text: "bonjour salut",
      stop: "complete",
      languages: [msg.language ?? "fr"],
      segments: [
        { start: 0, end: 0.4, text: "bonjour", speaker: 0 },
        { start: 0.3, end: 0.8, text: "salut", speaker: 1 },
      ],
      tokens: [
        { start: 0, end: 0.4, text: "bonjour" },
        { start: 0.3, end: 0.8, text: " salut" },
      ],
      readableReason: { "say-failed": "exit-1-MemoryError", "say-other": "bonjour marie" }[msg.id],
      readable: { "say-large": "large", "say-failed": "failed", "say-other": 7 }[msg.id],
    });
  }
});
`,
    );

    const engine = createDicowEngine({
      executable: process.execPath,
      executableArgs: [fakeWorker],
      speechBinary: "/bin/true",
      diarizer: {
        artifactId: DIARIZER_ARTIFACT.artifactId,
        version: DIARIZER_ARTIFACT.version,
        dir,
        path: weights,
        sha256: DIARIZER_ARTIFACT.sha256,
        sizeBytes: DIARIZER_ARTIFACT.sizeBytes,
        licenseId: DIARIZER_ARTIFACT.license.id,
      },
    });

    try {
      const result = await engine.transcribe({
        id: "req-1",
        samples: new Int16Array(16_000),
        sampleRate: 16_000,
        speakers: true,
        timestamps: true,
        language: "fr",
      });
      expect(result.text).toBe("bonjour salut");
      expect(result.segments).toHaveLength(2);
      expect(result.segments[0]?.speaker).toBe(0);
      expect(result.segments[1]?.speaker).toBe(1);
      expect(result.provenance.engineId).toBe(DICOW_MANIFEST.id);
      expect(result.provenance.modelSha256).toBe(DICOW_MODEL_SHA256);
      expect(result.provenance.runtime).toBe("dicow-worker 1");
      // What wrote the marks is said after the runtime, never instead of the engine;
      // a word this version does not know fails nothing.
      // Its reason is a code of a closed list: free words are left out.
      const said = async (id: string) => {
        const { provenance } = await engine.transcribe({
          id,
          samples: new Int16Array(16_000),
          sampleRate: 16_000,
          speakers: true,
          timestamps: true,
        });
        return [provenance.runtime, provenance.config["readableReason"]];
      };
      expect(await said("say-large")).toEqual(["dicow-worker 1, readable large", undefined]);
      expect(await said("say-failed")).toEqual([
        `dicow-worker 1${READABLE_FAILED}`,
        "exit-1-MemoryError",
      ]);
      expect(await said("say-other")).toEqual(["dicow-worker 1", undefined]);
    } finally {
      await engine.unload();
    }
  });
});
