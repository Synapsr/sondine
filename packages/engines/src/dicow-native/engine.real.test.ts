import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DIARIZER_ARTIFACT,
  DICOW_Q5_ARTIFACT,
  DICOW_Q8_ARTIFACT,
  type CatalogArtifact,
} from "../models/catalog.ts";
import type { InstalledArtifact } from "../models/store.ts";
import { createDicowNativeEngine } from "./engine.ts";

// DiCoW on this Mac (ADR 067) on two voices of macOS `say`: speech.cpp's
// Sortformer fed on stdin, then Sondine's DiCoW worker with its turns. Opt in
// with SONDINE_REAL_ENGINE=1, and give SONDINE_DICOW_BINARY (the staged
// Sondine DiCoW.app's worker) and SONDINE_DICOW_WEIGHTS (a Q8_0 file, or a
// Q5_0 one with SONDINE_DICOW_QUANT=q5_0). The speech binary and the
// diarizer default to the bench's pinned copies; SONDINE_SPEECH_BINARY and
// SONDINE_DIARIZER_WEIGHTS point elsewhere.

const bench = join(homedir(), "Library/Application Support/sondine-bench");
const speechBinary = process.env.SONDINE_SPEECH_BINARY ?? join(bench, "speech-cpp/0.9.3/speech");
const dicowBinary = process.env.SONDINE_DICOW_BINARY ?? "";
const dicowWeights = process.env.SONDINE_DICOW_WEIGHTS ?? "";
const dicowArtifact =
  process.env.SONDINE_DICOW_QUANT === "q5_0" ? DICOW_Q5_ARTIFACT : DICOW_Q8_ARTIFACT;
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

describe.skipIf(process.env.SONDINE_REAL_ENGINE !== "1")("DiCoW on this Mac (real)", () => {
  it("gives each of two voices its own words, each word its time", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sondine-dicow-"));
    const engine = createDicowNativeEngine({
      dicowBinary,
      speechBinary,
      model: installed(dicowArtifact, dicowWeights),
      diarizer: installed(DIARIZER_ARTIFACT, diarizerWeights),
    });
    try {
      const first = say(
        dir,
        "Thomas",
        "Bonjour, je m'appelle Thomas. Nous testons la transcription de Sondine sur ce Mac, avec deux voix bien distinctes.",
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
      // As the scheduler does: a load, then the requests.
      await engine.load();
      const result = await engine.transcribe({
        id: "real-dicow-1",
        samples,
        sampleRate: 16_000,
        speakers: true,
        timestamps: true,
      });
      expect(result.stop).toBe("complete");
      expect(new Set(result.segments.map((segment) => segment.speaker)).size).toBe(2);
      expect(result.text.toLowerCase()).toContain("thomas");
      expect(result.text.toLowerCase()).toContain("montréal");
      expect(result.languages).toEqual(["fr"]);
      expect(result.segments.every((segment) => segment.tokens.length > 0)).toBe(true);
      expect(result.provenance).toMatchObject({
        engineId: "dicow-v3.3-large-nemotron-diar",
        modelSha256: dicowArtifact.sha256,
      });
      // The next request stops DiCoW's worker before the diarization.
      const worker = engine.pid();
      let alive = true;
      const again = engine.transcribe({
        id: "real-dicow-2",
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
