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
} from "./index.ts";
import { REMOTE_ENGINES, remoteEngineFor } from "./remote/index.ts";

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
    expect(remoteEngineFor(DICOW_MODEL_SHA256, DICOW_MANIFEST.version)).toBe(REMOTE_ENGINES.dicow);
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
    } finally {
      await engine.unload();
    }
  });
});
