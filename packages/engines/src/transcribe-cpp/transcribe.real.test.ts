import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { InstalledArtifact } from "../models/store.ts";
import { TRANSCRIBE_MODELS, createTranscribeEngine } from "./engine.ts";
import { TRANSCRIBE_CPP_RUNTIME } from "./runtime.ts";

// The real transcribe.cpp worker on clips macOS `say` makes at test time (never
// committed), for each dictation model found. Runs when both are given:
//   SONDINE_TRANSCRIBE_BINARY  an unsandboxed worker, e.g. the build cache's
//     transcribe.cpp/<revision>/build/bin/sondine-transcribe-worker (the
//     staged app's sandbox reads only Sondine's models folder)
//   SONDINE_TRANSCRIBE_MODELS  a folder of the models under their upstream
//     names, as Hex keeps them (an APFS clone of Hex's folder costs nothing)
// The weights are not hashed again: the folder is trusted to hold the pinned files.
// Measurements go to SONDINE_REAL_ENGINE_REPORT, default
// $TMPDIR/sondine-transcribe-real.json: Vitest hides a passing test's logs.

const binary = process.env.SONDINE_TRANSCRIBE_BINARY ?? "";
const modelsDir = process.env.SONDINE_TRANSCRIBE_MODELS ?? "";
const reportPath =
  process.env.SONDINE_REAL_ENGINE_REPORT ?? join(tmpdir(), "sondine-transcribe-real.json");

const upstreamName = (url: string) => url.split("/").at(-1) ?? "";
const present = TRANSCRIBE_MODELS.filter(
  (model) => modelsDir !== "" && existsSync(join(modelsDir, upstreamName(model.artifact.url))),
);
const runnable = binary !== "" && existsSync(binary) && present.length > 0;

/** Mono 16 kHz PCM16 of `text` said by `voice`. */
function say(dir: string, name: string, voice: string, text: string): Int16Array {
  const aiff = join(dir, `${name}.aiff`);
  const wav = join(dir, `${name}.wav`);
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

const words = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((word) => word !== "");

describe.skipIf(!runnable)("transcribe.cpp worker (real)", () => {
  let dir: string;
  let french: Int16Array;
  let english: Int16Array;
  const report: Record<string, unknown>[] = [];

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "sondine-transcribe-real-"));
    french = say(
      dir,
      "fr",
      "Thomas",
      "Bonjour Claire, je te confirme la réunion de jeudi dans la grande salle.",
    );
    english = say(dir, "en", "Samantha", "Hi Claire, I am confirming our meeting on Thursday.");
  });
  afterAll(() => {
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    rmSync(dir, { recursive: true, force: true });
  });

  for (const model of present) {
    it(
      `transcribes French and English with ${model.artifact.artifactId}`,
      { timeout: 120_000 },
      async () => {
        const artifact: InstalledArtifact = {
          artifactId: model.artifact.artifactId,
          version: model.artifact.version,
          dir: modelsDir,
          path: join(modelsDir, upstreamName(model.artifact.url)),
          sizeBytes: model.artifact.sizeBytes,
          sha256: model.artifact.sha256,
          licenseId: model.artifact.license.id,
        };
        const engine = createTranscribeEngine({ transcribeBinary: binary, artifact });
        try {
          const { loadMs } = await engine.load();
          const fr = await engine.transcribe({
            id: "fr",
            samples: french,
            sampleRate: 16000,
            language: "fr",
            speakers: false,
            timestamps: false,
          });
          const en = await engine.transcribe({
            id: "en",
            samples: english,
            sampleRate: 16000,
            language: "en",
            speakers: false,
            timestamps: false,
          });
          expect(words(fr.text)).toEqual(expect.arrayContaining(["bonjour", "claire", "jeudi"]));
          expect(words(en.text)).toEqual(expect.arrayContaining(["claire", "meeting", "thursday"]));
          expect(fr.languages).toEqual(["fr"]);
          report.push({
            model: model.artifact.artifactId,
            loadMs,
            french: { audioMs: fr.metrics.audioMs, computeMs: fr.metrics.computeMs, text: fr.text },
            english: {
              audioMs: en.metrics.audioMs,
              computeMs: en.metrics.computeMs,
              text: en.text,
            },
          });
        } finally {
          await engine.unload();
        }
      },
    );
  }

  it(
    "answers protocol mistakes without dying, and ends cleanly at end of input",
    { timeout: 120_000 },
    async () => {
      const model = present[0];
      if (model === undefined) return;
      const child = spawn(binary, [
        "worker",
        join(modelsDir, upstreamName(model.artifact.url)),
        "--device",
        "gpu",
        "--threads",
        "2",
      ]);
      const lines: Record<string, unknown>[] = [];
      const waiting: ((line: Record<string, unknown>) => void)[] = [];
      createInterface({ input: child.stdout }).on("line", (line) => {
        const message = JSON.parse(line) as Record<string, unknown>;
        lines.push(message);
        waiting.shift()?.(message);
      });
      const next = () => new Promise<Record<string, unknown>>((resolve) => waiting.push(resolve));
      const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);
      const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
      const pcm = Buffer.from(french.buffer, french.byteOffset, 16_000 * 2).toString("base64");

      expect(await next()).toMatchObject({
        type: "ready",
        protocol: 3,
        version: TRANSCRIBE_CPP_RUNTIME.version,
      });
      child.stdin.write("not json\n");
      expect(await next()).toMatchObject({ type: "error", error: { code: "invalid_json" } });
      send({ type: "hello", id: "a" });
      expect(await next()).toMatchObject({ type: "error", error: { option: "type" } });
      send({ type: "chunk", id: "a", seq: 1, pcm });
      expect(await next()).toMatchObject({ type: "error", id: "a", error: { option: "seq" } });
      send({ type: "chunk", id: "b", seq: 0, pcm: "not base64!" });
      expect(await next()).toMatchObject({ type: "error", id: "b", error: { option: "pcm" } });
      send({ type: "chunk", id: "c", seq: 0, pcm });
      send({ type: "cancel", id: "c" });
      expect(await next()).toEqual({ type: "cancelled", id: "c" });
      send({ type: "chunk", id: "d", seq: 0, pcm });
      send({
        type: "transcribe",
        id: "d",
        sample_rate: 16000,
        timestamps: false,
        speakers: false,
        language: "xx",
      });
      expect(await next()).toMatchObject({ type: "error", id: "d", error: { option: "language" } });
      send({ type: "chunk", id: "e", seq: 0, pcm });
      send({
        type: "transcribe",
        id: "e",
        sample_rate: 16000,
        timestamps: false,
        speakers: false,
        language: "fr",
      });
      expect(await next()).toMatchObject({ type: "end", id: "e", stop: "complete" });
      // A request still receiving audio when input ends is refused, then the worker exits 0.
      send({ type: "chunk", id: "f", seq: 0, pcm });
      child.stdin.end();
      expect(await next()).toMatchObject({ type: "error", id: "f", error: { code: "cancelled" } });
      expect(await exited).toBe(0);
      expect(lines.every((line) => typeof line["type"] === "string")).toBe(true);
    },
  );
});
