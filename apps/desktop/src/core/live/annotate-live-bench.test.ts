import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createParakeetEngine,
  PARAKEET_ARTIFACTS,
  PARAKEET_ULTRA_ARTIFACT,
  type AsrEngine,
} from "@sondine/engines";
import { afterAll, beforeAll, describe, it } from "vitest";

// Opt-in, on this Mac's own model: what reading a whole call live costs
// while annotating is on (ADR 065, amended 2026-12-16), and how long after a
// pointing phrase is said the helper hears it.
//
//   SONDINE_BENCH=1 SONDINE_SPEECH_BINARY=<speech> SONDINE_PARAKEET_MODEL=<model.gguf> [SONDINE_PARAKEET_ARTIFACT=<id>] \
//     [SONDINE_BENCH_MINUTES=10] \
//     nice -n 19 pnpm --filter @sondine/desktop exec vitest run src/core/live/annotate-live-bench.test.ts
//
// Real: speech.cpp's worker and Parakeet, the requests LiveTranscriber makes.
// Simulated: the call's microphone, a synthetic voice (macOS `say`, made in a
// temporary folder and deleted, never a person's voice): sentences with
// silences between them (the far side speaking), about 40 % of the time
// voiced, some saying « regarde ici ». As in core, every 2 s commit: each
// sentence ended since is read once, whole, then the sentence being said is
// read from its pre-roll to what is imported, when it grew. Times are on the
// call's own clock; the requests run back to back, so the worker's CPU over
// the call's length is its share of a real call. Prints the requests, the
// worker's CPU time and footprint, and the delay of each phrase: from its
// last word's end to the end of the request that first held it. No text, no
// audio kept.

const enabled = process.env["SONDINE_BENCH"] === "1";
const speechBinary = process.env["SONDINE_SPEECH_BINARY"] ?? "";
const modelPath = process.env["SONDINE_PARAKEET_MODEL"] ?? "";
/**
 * The Parakeet the file is: Ultra, or v3 with
 * SONDINE_PARAKEET_ARTIFACT=parakeet-tdt-0.6b-v3-f16 (to compare them).
 */
const PARAKEET =
  PARAKEET_ARTIFACTS.find(
    (artifact) => artifact.artifactId === process.env["SONDINE_PARAKEET_ARTIFACT"],
  ) ?? PARAKEET_ULTRA_ARTIFACT;
const MINUTES = Number(process.env["SONDINE_BENCH_MINUTES"] ?? "10");
const RATE = 16_000;
/** The importer's commit cadence, and LiveTranscriber's tick. */
const COMMIT_MS = 2_000;
/** The pre-roll before a sentence, as the helper keeps it. */
const PRE_ROLL_MS = 1_500;

const SENTENCES = [
  "Alors on reprend le planning de la semaine prochaine avec toute l'équipe.",
  "Regarde ici, le chiffre de la deuxième colonne ne correspond pas au total.",
  "Je pense qu'on peut livrer la maquette jeudi si personne n'est malade.",
  "Tu peux m'envoyer le lien vers le document quand tu as une minute ?",
  "Regarde ici en haut à droite, le bouton est décalé de quelques pixels.",
  "D'accord, je note ça et je reviens vers toi demain matin.",
  "Le client voulait surtout savoir si le budget tenait toujours.",
  "Voilà, maintenant on passe au point suivant de la liste.",
] as const;

/** PCM16 mono 16 kHz of `text`, said by macOS's French voice. */
function said(dir: string, name: string, text: string): Int16Array {
  const aiff = join(dir, `${name}.aiff`);
  const wav = join(dir, `${name}.wav`);
  execFileSync("say", ["-v", "Thomas", "-o", aiff, text]);
  execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff, wav]);
  const bytes = readFileSync(wav);
  const data = bytes.indexOf("data", 12, "latin1");
  const length = bytes.readUInt32LE(data + 4);
  const pcm = new Int16Array(length / 2);
  for (let i = 0; i < pcm.length; i++) pcm[i] = bytes.readInt16LE(data + 8 + i * 2);
  rmSync(aiff);
  rmSync(wav);
  return pcm;
}

/** The worker's CPU seconds and resident MiB, by its PID (the one this test started). */
function usage(pid: number): { cpuS: number; rssMiB: number } {
  const [time = "0:0", rss = "0"] = execFileSync("ps", ["-o", "time=,rss=", "-p", String(pid)], {
    encoding: "utf8",
  })
    .trim()
    .split(/\s+/u);
  const parts = time.split(":").map(Number);
  const cpuS = parts.reduce((sum, part) => sum * 60 + part, 0);
  return { cpuS, rssMiB: Number(rss) / 1024 };
}

const percentile = (values: readonly number[], p: number) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
};

describe.runIf(enabled)("reading a call live for the pointing phrases (ADR 065)", () => {
  let dir: string;
  let engine: AsrEngine;
  const voices: Int16Array[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "sondine-annotate-live-"));
    for (const [index, text] of SENTENCES.entries()) voices.push(said(dir, `s${index}`, text));
    engine = createParakeetEngine({
      speechBinary,
      artifact: {
        artifactId: PARAKEET.artifactId,
        version: PARAKEET.version,
        dir: join(modelPath, ".."),
        path: modelPath,
        sizeBytes: PARAKEET.sizeBytes,
        sha256: PARAKEET.sha256,
        licenseId: "CC-BY-4.0",
      },
    });
    await engine.load();
  }, 300_000);

  afterAll(async () => {
    await engine.unload();
    rmSync(dir, { recursive: true, force: true });
  });

  it("measures a call", async () => {
    // The microphone: sentences, each followed by 1.5 times its length of silence.
    const totalMs = MINUTES * 60_000;
    const sentences: { startMs: number; endMs: number; voice: Int16Array; cue: boolean }[] = [];
    let at = 3_000;
    for (let index = 0; at < totalMs - 20_000; index++) {
      const voice = voices[index % voices.length] ?? new Int16Array(0);
      const lengthMs = (voice.length / RATE) * 1_000;
      sentences.push({
        startMs: at,
        endMs: at + lengthMs,
        voice,
        cue: SENTENCES[index % SENTENCES.length]?.startsWith("Regarde ici") ?? false,
      });
      at += lengthMs * 2.5;
    }
    const mic = new Int16Array(Math.ceil((totalMs / 1_000) * RATE));
    for (const sentence of sentences)
      mic.set(sentence.voice, Math.floor((sentence.startMs / 1_000) * RATE));
    const slice = (fromMs: number, toMs: number) =>
      mic.slice(
        Math.max(0, Math.floor((fromMs / 1_000) * RATE)),
        Math.floor((toMs / 1_000) * RATE),
      );

    const pid = engine.pid();
    if (pid === undefined) throw new Error("no worker");
    const before = usage(pid);
    let peakMiB = before.rssMiB;
    const computeMs: number[] = [];
    let audioSentMs = 0;
    const delays: number[] = [];
    const read = new Set<number>();
    /** How far each sentence being said was last read, by its index. */
    const followed = new Map<number, number>();
    const request = async (fromMs: number, toMs: number) => {
      const began = performance.now();
      const result = await engine.transcribe({
        id: `bench-${computeMs.length}`,
        samples: slice(fromMs, toMs),
        sampleRate: RATE,
        speakers: false,
        timestamps: true,
      });
      const ms = performance.now() - began;
      computeMs.push(ms);
      audioSentMs += toMs - fromMs;
      peakMiB = Math.max(peakMiB, usage(pid).rssMiB);
      return { text: result.text.toLowerCase(), ms };
    };
    /** Each phrase's end, heard or not yet. */
    const phrases = sentences.flatMap((sentence, index) =>
      sentence.cue ? [{ index, endMs: sentence.startMs + 1_100, heard: false }] : [],
    );
    for (let commit = COMMIT_MS; commit <= totalMs; commit += COMMIT_MS) {
      let spentMs = 0;
      const hear = (index: number, text: string, upToMs: number) => {
        for (const phrase of phrases) {
          if (phrase.heard || phrase.index !== index || upToMs < phrase.endMs) continue;
          if (!text.includes("regarde") || !text.includes("ici")) continue;
          phrase.heard = true;
          delays.push(commit - phrase.endMs + spentMs);
        }
      };
      // Each sentence ended since the last commit: read once, whole.
      for (const [index, sentence] of sentences.entries()) {
        if (read.has(index) || sentence.endMs > commit) continue;
        read.add(index);
        const { text, ms } = await request(sentence.startMs - PRE_ROLL_MS, sentence.endMs);
        spentMs += ms;
        hear(index, text, sentence.endMs);
        followed.delete(index);
      }
      // The sentence being said: from its pre-roll to what is imported, when it grew.
      const speaking = sentences.findIndex((s) => s.startMs < commit && s.endMs > commit);
      const sentence = sentences[speaking];
      if (sentence !== undefined && followed.get(speaking) !== commit) {
        const { text, ms } = await request(sentence.startMs - PRE_ROLL_MS, commit);
        spentMs += ms;
        followed.set(speaking, commit);
        hear(speaking, text, commit);
      }
    }
    const after = usage(pid);
    const voicedMs = sentences.reduce((sum, s) => sum + s.endMs - s.startMs, 0);
    const lines = [
      `call ${MINUTES} min, voiced ${(voicedMs / 60_000).toFixed(1)} min (${Math.round((voicedMs / totalMs) * 100)} %)`,
      `requests ${computeMs.length}, audio sent ${(audioSentMs / 60_000).toFixed(1)} min`,
      `request ms: median ${Math.round(percentile(computeMs, 50))}, p95 ${Math.round(percentile(computeMs, 95))}, max ${Math.round(Math.max(...computeMs))}`,
      `compute ${(computeMs.reduce((a, b) => a + b, 0) / 1_000).toFixed(1)} s over the call`,
      `worker CPU ${(after.cpuS - before.cpuS).toFixed(1)} s: ${(((after.cpuS - before.cpuS) / (totalMs / 1_000)) * 100).toFixed(2)} % of one core over the call`,
      `worker resident: ${Math.round(before.rssMiB)} MiB loaded, ${Math.round(peakMiB)} MiB peak`,
      `phrases heard ${delays.length}/${phrases.length}; delay ms: median ${Math.round(percentile(delays, 50))}, p95 ${Math.round(percentile(delays, 95))}, max ${Math.round(Math.max(...delays))}`,
    ];
    console.log(lines.join("\n"));
  }, 3_600_000);
});
