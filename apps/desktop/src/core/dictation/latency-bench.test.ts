import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildVocabulary } from "@sondine/core";
import { DEFAULT_DICTATION_SETTINGS, type DictationSettings } from "@sondine/db";
import {
  createParakeetEngine,
  PARAKEET_ARTIFACT,
  shareEngine,
  type AsrEngine,
} from "@sondine/engines";
import { afterAll, beforeAll, describe, it } from "vitest";
import type { DictationToMain } from "../../shared/core-messages";
import { DictationController } from "./controller";
import { dictationOutput } from "./output";

// Opt-in, on this Mac's own model: the time from the key's release to the
// text core hands to main for pasting, for Sondine's own dictation (ADR 056).
//
//   SONDINE_BENCH=1 SONDINE_SPEECH_BINARY=<speech> SONDINE_PARAKEET_MODEL=<model.gguf> \
//     pnpm --filter @sondine/desktop exec vitest run src/core/dictation/latency-bench.test.ts
//
// Real: DictationController, its session, speech.cpp's worker and Parakeet,
// shared four ways with Dictate first as in core. Simulated: the helper. It
// writes a synthetic voice (macOS `say`, made in a temporary folder and
// deleted, never a person's voice) to the dictation's file in real time,
// says its progress every tick, and at the release goes on with the tail
// (silence after the last word: 200 ms, as the helper's energy gate ends it)
// and says `dictation.stopped` at its next tick. The near-live text may run
// beside it (SONDINE_BENCH_LIVE=1): it transcribes 4 s windows on its own
// handle, as LiveTranscriber does; so may a light final transcription
// (SONDINE_BENCH_FINAL=1): 30 s windows on the final handle (ADR 062). With
// SONDINE_BENCH_RELEASE=mid the key comes up 150 ms before the last word ends,
// and the tail lasts until 100 ms after it, as the helper's gate would. Each
// delivered text is compared with one pass on exactly the audio the helper
// wrote (what main transcribes), through the same output rules; only the count
// of equal ones is printed, and how many texts the pass started at the
// release gave (SONDINE_BENCH_NOISE puts a room under the voice). Medians and
// 95th percentiles; no text, no audio kept.

const enabled = process.env["SONDINE_BENCH"] === "1";
const speechBinary = process.env["SONDINE_SPEECH_BINARY"] ?? "";
const modelPath = process.env["SONDINE_PARAKEET_MODEL"] ?? "";
/** The helper's dictation tick, ms. */
const TICK_MS = 100;
/**
 * The helper at the release. `main`: the stop takes the samples written at
 * the last tick (up to 100 ms before the release), and the tail is watched
 * at the 100 ms ticks. `tick25`: the same stop, the tail watched every
 * 25 ms from the release. `drain25`: the microphone is drained at the release,
 * and the tail is watched every 25 ms from it.
 */
const HELPER_MODES = ["main", "tick25", "drain25"] as const;
const HELPER = HELPER_MODES.find((mode) => mode === process.env["SONDINE_BENCH_HELPER"]) ?? "main";
const LIVE = process.env["SONDINE_BENCH_LIVE"] === "1";
const FINAL = process.env["SONDINE_BENCH_FINAL"] === "1";
const MID = process.env["SONDINE_BENCH_RELEASE"] === "mid";
/**
 * A room under the voice, all along: `pink:<dBFS>` (a fan, an office) or
 * `babble:<dBFS>` (a café: other `say` voices mixed, far off). Generated here.
 */
const NOISE = process.env["SONDINE_BENCH_NOISE"] ?? "none";
const RUNS = Number(process.env["SONDINE_BENCH_RUNS"] ?? "10");
const RESULTS = process.env["SONDINE_BENCH_JSON"];

const RATE = 16_000;
/** The helper's pre-roll before the press, and the user's lag after the last word. */
const BEFORE_MS = 500;
const RELEASE_AFTER_MS = 150;
/** The helper's tail: at least 3 200 samples, until its gate closes (100 ms after the voice), at most 9 600. */
const TAIL_MIN_MS = 200;
const TAIL_MAX_MS = 600;
const HANGOVER_MS = 100;

const SENTENCES = [
  ["short", "Rappelle-moi d'appeler Camille demain matin."],
  [
    "medium",
    "Bonjour à tous, je vous envoie le compte rendu de la réunion de ce matin, avec les trois points que nous avons décidés ensemble.",
  ],
  [
    "long",
    "Pour le projet, il faudrait que l'on termine la maquette avant vendredi, que l'on prévienne le client du nouveau planning, et que quelqu'un vérifie les chiffres du budget avant la présentation de la semaine prochaine, parce que la dernière fois il y avait des erreurs dans le tableau.",
  ],
] as const;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

/** `length` samples of seeded pink noise at `db` dBFS RMS (Paul Kellet's filter). */
function pink(length: number, db: number): Int16Array {
  let seed = 12_345;
  const white = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
    return seed / 2 ** 30 - 1;
  };
  const raw = new Float64Array(length);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < length; i++) {
    const w = white();
    b0 = 0.997_65 * b0 + w * 0.099_046;
    b1 = 0.963 * b1 + w * 0.296_516_4;
    b2 = 0.57 * b2 + w * 1.052_691_3;
    raw[i] = b0 + b1 + b2 + w * 0.184_8;
  }
  return scaled(raw, db);
}

/** Several voices said at once, offset, as a far-off café. */
function babble(dir: string, length: number, db: number): Int16Array {
  const lines = [
    "Tu as vu le match hier soir, c'était incroyable jusqu'à la fin.",
    "Je prendrai un café allongé et un croissant s'il vous plaît.",
    "On se retrouve à la gare vers six heures, ça te va ?",
    "Elle m'a dit qu'elle partait en vacances la semaine prochaine.",
  ];
  const raw = new Float64Array(length);
  lines.forEach((line, index) => {
    const voice = said(dir, `babble-${index}`, line);
    for (let i = 0; i < length; i++)
      raw[i] = (raw[i] ?? 0) + (voice[(i + index * 7_919) % voice.length] ?? 0);
  });
  return scaled(raw, db);
}

function scaled(raw: Float64Array, db: number): Int16Array {
  let energy = 0;
  for (const value of raw) energy += value * value;
  const rms = Math.sqrt(energy / Math.max(1, raw.length));
  const gain = rms === 0 ? 0 : (32_768 * 10 ** (db / 20)) / rms;
  return Int16Array.from(raw, (value) =>
    Math.max(-32_768, Math.min(32_767, Math.round(value * gain))),
  );
}

function quantile(values: readonly number[], q: number): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? Number.NaN;
}

describe.runIf(enabled)("dictation, release to text", { timeout: 1_800_000 }, () => {
  let dir: string;
  let handles: AsrEngine[];
  const voices = new Map<string, Int16Array>();
  let room: Int16Array = new Int16Array(0);
  /** The voice in the room: their samples added. */
  const inRoom = (audio: Int16Array) =>
    Int16Array.from(audio, (value, i) =>
      Math.max(-32_768, Math.min(32_767, value + (room[i] ?? 0))),
    );

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "sondine-latency-"));
    for (const [name, text] of SENTENCES) voices.set(name, said(dir, name, text));
    const [kind, level] = NOISE.split(":");
    const longest = Math.max(...[...voices.values()].map((voice) => voice.length)) + 3 * RATE;
    room =
      kind === "pink"
        ? pink(longest, Number(level))
        : kind === "babble"
          ? babble(dir, longest, Number(level))
          : new Int16Array(longest);
    const engine = createParakeetEngine({
      speechBinary,
      artifact: {
        artifactId: PARAKEET_ARTIFACT.artifactId,
        version: PARAKEET_ARTIFACT.version,
        dir: join(modelPath, ".."),
        path: modelPath,
        sizeBytes: PARAKEET_ARTIFACT.sizeBytes,
        sha256: PARAKEET_ARTIFACT.sha256,
        licenseId: "CC-BY-4.0",
      },
    });
    handles = shareEngine(engine, 4, { first: [2] });
    await engine.load();
  }, 300_000);

  afterAll(async () => {
    // Each handle that ran a request holds the shared worker: all let go, it unloads.
    for (const handle of handles) await handle.unload();
    rmSync(dir, { recursive: true, force: true });
  });

  it("measures each sentence", async () => {
    const dictate = handles[2];
    const live = handles[0];
    if (dictate === undefined || live === undefined) throw new Error("no engine");
    const settings: DictationSettings = { ...DEFAULT_DICTATION_SETTINGS, enabled: true };
    const posted: DictationToMain[] = [];
    let earlyKept = 0;
    let delivered: (() => void) | null = null;
    // The helper's file, written by the simulated helper.
    let file = "";
    const controller = new DictationController({
      dataDir: dir,
      settings: () => settings,
      saveSettings: () => settings,
      post: (message) => {
        posted.push(message);
        if (message.kind === "deliver") lastText = message.text;
        if (message.kind === "deliver" || message.kind === "flash") delivered?.();
      },
      helper: {
        start: async (_id, path) => {
          file = path;
          writeFileSync(path, Buffer.alloc(0));
        },
        stop: async () => undefined,
        cancel: async () => undefined,
      },
      engineFor: () => dictate,
      models: () => [
        {
          artifactId: PARAKEET_ARTIFACT.artifactId,
          runtime: "speech.cpp",
          available: true,
          languages: ["fr", "en"],
          detectsLanguage: true,
          waitMs: 160,
          highlight: "hears-language",
          retired: false,
        },
      ],
      vocabulary: () => vocabulary,
      record: () => undefined,
      mark: () => undefined,
      paused: () => false,
      keepPaused: () => undefined,
      isKept: () => false,
      episodeAudio: () => null,
      log: (event, fields) => {
        if (event === "dictation.done" && fields["early"] === true) earlyKept += 1;
      },
    });

    const full = handles[1];
    if (full === undefined) throw new Error("no engine");
    const vocabulary = buildVocabulary({ names: ["Camille"], corrections: [] });

    // A light final transcription beside it: 30 s windows, one after another.
    const finalHandle = handles[3];
    let stopFinal = false;
    let finalRequests = 0;
    const finalLoop = (async () => {
      if (!FINAL || finalHandle === undefined) return;
      const long = voices.get("long") ?? new Int16Array(0);
      const window = new Int16Array(30 * RATE);
      for (let at = 0; at < window.length; at += long.length)
        window.set(long.subarray(0, Math.min(long.length, window.length - at)), at);
      for (;;) {
        if (stopFinal) break;
        finalRequests += 1;
        await finalHandle
          .transcribe({
            id: `final-${finalRequests}`,
            samples: window,
            sampleRate: RATE,
            speakers: false,
            timestamps: true,
          })
          .catch(() => undefined);
        await sleep(50);
      }
    })();

    // The near-live text beside it: 4 s windows of another voice, one after another.
    const other = voices.get("long") ?? new Int16Array(0);
    let liveOn = LIVE;
    const liveRun: { abort: AbortController | null } = { abort: null };
    let liveRequests = 0;
    const yielding = Reflect.get(controller, "onBusyChange");
    if (typeof yielding === "function") {
      Reflect.apply(yielding, controller, [
        (busy: boolean) => {
          liveOn = LIVE && !busy;
          if (busy) liveRun.abort?.abort();
        },
      ]);
    }
    let stopLive = false;
    const liveLoop = (async () => {
      for (;;) {
        if (stopLive) break;
        if (!liveOn) {
          await sleep(20);
          continue;
        }
        const from = (liveRequests * RATE) % Math.max(1, other.length - 4 * RATE);
        liveRun.abort = new AbortController();
        liveRequests += 1;
        await live
          .transcribe(
            {
              id: `live-${liveRequests}`,
              samples: other.subarray(from, from + 4 * RATE),
              sampleRate: RATE,
              speakers: false,
              timestamps: true,
            },
            { signal: liveRun.abort.signal },
          )
          .catch(() => undefined);
        await sleep(100);
      }
    })();

    const results: Record<string, number[]> = {};
    const same: Record<string, number> = {};
    let lastText = "";
    try {
      for (let run = 0; run < RUNS; run++) {
        for (const [name] of SENTENCES) {
          const voice = voices.get(name);
          if (voice === undefined) continue;
          const pre = (BEFORE_MS * RATE) / 1000;
          const quiet = new Int16Array(pre + voice.length + RATE);
          quiet.set(voice, pre);
          const audio = inRoom(quiet);
          // `say` ends its file with a little silence: the last word ends where the sound does.
          let lastSound = voice.length;
          while (lastSound > 0 && Math.abs(voice[lastSound - 1] ?? 0) < 300) lastSound -= 1;
          const voiceEnd = pre + lastSound;
          const releaseAt = MID
            ? voiceEnd - (150 * RATE) / 1000
            : pre + voice.length + (RELEASE_AFTER_MS * RATE) / 1000;
          lastText = "";
          const id = crypto.randomUUID();
          await controller.start(id);
          controller.started(id, false);
          // Real time: the helper writes what it heard every tick.
          const startedAt = performance.now();
          let written = 0;
          const writeUpTo = (samples: number) => {
            const to = Math.min(audio.length, samples);
            if (to <= written) return;
            const chunk = audio.subarray(written, to);
            appendFileSync(file, Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
            written = to;
          };
          const heardAt = (at: number) => pre + Math.floor(((at - startedAt) * RATE) / 1000);
          const until = async (at: number) => {
            const wait = at - performance.now();
            if (wait > 0) await sleep(wait);
          };
          const releaseWall = startedAt + ((releaseAt - pre) * 1000) / RATE;
          let tick = 1;
          for (;;) {
            const at = startedAt + tick * TICK_MS;
            if (at > releaseWall) break;
            await until(at);
            writeUpTo(heardAt(at));
            controller.progress(id, written, 0.5);
            tick += 1;
          }
          await until(releaseWall);
          const released = performance.now();
          if (HELPER === "drain25") writeUpTo(heardAt(released));
          const stopSample = written;
          const done = new Promise<void>((resolve) => {
            delivered = resolve;
          });
          void controller.stop(id);
          // The tail: at least 200 ms after the stop's sample, until 100 ms after the voice, at most 600 ms.
          const tailSamples = MID
            ? Math.min(
                (TAIL_MAX_MS * RATE) / 1000,
                Math.max(
                  (TAIL_MIN_MS * RATE) / 1000,
                  voiceEnd - stopSample + (HANGOVER_MS * RATE) / 1000,
                ),
              )
            : (TAIL_MIN_MS * RATE) / 1000;
          const tailEnd = stopSample + tailSamples;
          // `dictation.stopped` at the first tick that finds the tail complete.
          for (let k = 1; ; k++) {
            const at = HELPER === "main" ? startedAt + (tick + k - 1) * TICK_MS : released + k * 25;
            await until(at);
            writeUpTo(Math.min(heardAt(at), tailEnd));
            if (written >= tailEnd) break;
          }
          void controller.stopped(id, written, true, "stop");
          await done;
          const ms = performance.now() - released;
          (results[name] ??= []).push(ms);
          // What main gives: one pass on exactly what the helper wrote, then the same output rules.
          const whole = await full.transcribe({
            id: `reference-${run}-${name}`,
            samples: audio.subarray(0, written),
            sampleRate: RATE,
            speakers: false,
            timestamps: false,
          });
          if (lastText === dictationOutput(whole.text, vocabulary))
            same[name] = (same[name] ?? 0) + 1;
          await sleep(400);
        }
      }
    } finally {
      stopLive = true;
      stopFinal = true;
      liveRun.abort?.abort();
      await finalLoop;
      await liveLoop;
    }
    const deliveredCount = posted.filter((message) => message.kind === "deliver").length;
    const summary = Object.fromEntries(
      Object.entries(results).map(([name, values]) => [
        name,
        {
          runs: values.length,
          medianMs: Math.round(quantile(values, 0.5)),
          p95Ms: Math.round(quantile(values, 0.95)),
          sameAsWholePass: same[name] ?? 0,
        },
      ]),
    );
    console.log(
      JSON.stringify({
        tickMs: TICK_MS,
        live: LIVE,
        final: FINAL,
        release: MID ? "mid" : "end",
        noise: NOISE,
        liveRequests,
        finalRequests,
        delivered: deliveredCount,
        earlyKept,
        summary,
      }),
    );
    if (RESULTS !== undefined)
      writeFileSync(
        RESULTS,
        `${JSON.stringify({ helper: HELPER, live: LIVE, final: FINAL, release: MID ? "mid" : "end", noise: NOISE, delivered: deliveredCount, earlyKept, summary }, null, 2)}\n`,
      );
    await controller.close();
  });
});
