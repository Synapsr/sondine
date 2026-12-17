import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createLightQwen3Engine } from "./light-engines.ts";
import { DIARIZER_ARTIFACT, LIGHT_ASR_ARTIFACT, type CatalogArtifact } from "./models/catalog.ts";
import type { InstalledArtifact } from "./models/store.ts";

// The real light transcription (ADR 062) on two voices of macOS `say`:
// speech.cpp's Sortformer fed on stdin, then Qwen3-ASR in its worker. Opt in
// with SONDINE_REAL_ENGINE=1. Defaults to the bench's pinned copies;
// SONDINE_SPEECH_BINARY, SONDINE_LIGHT_ASR_WEIGHTS and SONDINE_DIARIZER_WEIGHTS
// point elsewhere.

const bench = join(homedir(), "Library/Application Support/sondine-bench");
const speechBinary = process.env.SONDINE_SPEECH_BINARY ?? join(bench, "speech-cpp/0.9.3/speech");
const textWeights =
  process.env.SONDINE_LIGHT_ASR_WEIGHTS ??
  join(bench, "models/qwen3-asr-1.7b/Qwen3-ASR-1.7B-Q8_0.gguf");
const diarizerWeights =
  process.env.SONDINE_DIARIZER_WEIGHTS ??
  join(bench, "models/nemotron-3-diarization/Nemotron-3-Diarization-99M-Q8_0.gguf");

const installed = (artifact: CatalogArtifact, path: string): InstalledArtifact => ({
  artifactId: artifact.artifactId,
  version: artifact.version,
  dir: join(path, ".."),
  path,
  sizeBytes: artifact.sizeBytes,
  sha256: artifact.sha256,
  licenseId: artifact.license.id,
});

/** Mono 16 kHz PCM16 of `text` said by `voice`. */
function say(dir: string, voice: string, text: string): Int16Array {
  const aiff = join(dir, `${voice}.aiff`);
  const wav = join(dir, `${voice}.wav`);
  execFileSync("say", ["-v", voice, "-o", aiff, text]);
  execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff, wav]);
  const bytes = readFileSync(wav);
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const id = bytes.toString("ascii", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    if (id === "data") {
      const data = bytes.subarray(offset + 8, offset + 8 + size);
      return new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error(`no data chunk in ${wav}`);
}

describe.skipIf(process.env.SONDINE_REAL_ENGINE !== "1")("the light transcription (real)", () => {
  it("gives each of two voices its own words", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sondine-light-"));
    const engine = createLightQwen3Engine({
      speechBinary,
      text: installed(LIGHT_ASR_ARTIFACT, textWeights),
      diarizer: installed(DIARIZER_ARTIFACT, diarizerWeights),
    });
    try {
      const first = say(
        dir,
        "Thomas",
        "Bonjour, je m'appelle Thomas. Nous testons la transcription légère de Sondine sur ce Mac, avec deux voix bien distinctes.",
      );
      const silence = new Int16Array(16_000);
      const second = say(
        dir,
        "Amélie",
        "Très bien. Et moi, je réponds depuis Montréal, sans aucun accès au réseau, pour voir si les voix sont séparées.",
      );
      const samples = new Int16Array(first.length + silence.length + second.length);
      samples.set(first, 0);
      samples.set(second, first.length + silence.length);
      const end = samples.length / 16_000;
      // As the scheduler does: a load, then the requests.
      await engine.load();
      const result = await engine.transcribe({
        id: "real-light-1",
        samples,
        sampleRate: 16_000,
        speakers: true,
        timestamps: true,
        speech: [
          { startSec: 0, endSec: first.length / 16_000 },
          { startSec: (first.length + silence.length) / 16_000, endSec: end },
        ],
      });
      expect(result.stop).toBe("complete");
      expect(new Set(result.segments.map((segment) => segment.speaker)).size).toBe(2);
      expect(result.text.toLowerCase()).toContain("thomas");
      expect(result.text.toLowerCase()).toContain("montréal");
      expect(result.provenance.engineId).toBe("light-qwen3-asr-1.7b");
      // The next request stops Qwen3-ASR's worker before the diarization.
      const worker = engine.pid();
      let alive = true;
      const again = engine.transcribe({
        id: "real-light-2",
        samples,
        sampleRate: 16_000,
        speakers: true,
        timestamps: true,
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      try {
        if (worker !== undefined) process.kill(worker, 0);
      } catch {
        alive = false;
      }
      expect(alive).toBe(false);
      expect((await again).segments.length).toBeGreaterThan(0);
    } finally {
      await engine.unload();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);
});
