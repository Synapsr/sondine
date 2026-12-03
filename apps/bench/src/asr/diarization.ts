import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { sumErrorCounts, wordErrorRate, type ErrorCounts } from "@sondine/core";
import { SORTFORMER_MODEL } from "../golden/tools.ts";
import { cachePath, fetchPinned, PROBE_WEIGHTS, SILERO_VAD, speechExecutable } from "./assets.ts";
import {
  footprintBytes,
  type HypothesisSegment,
  loadMeetings,
  type Meeting,
  meeteval,
  type MeetEvalScore,
  mixBytes,
  scoringWords,
  segLst,
  wavFile,
} from "./meetings.ts";

// Speakers for a light transcription tier (bench only, never the product): the
// SUMM-RE meetings of `asr meetings`, diarized by Nemotron-3-Diarization
// converted to Core ML (predict-woo, Neural Engine, streamed) and by the GGUF
// Sortformer of speech.cpp, then the words of a small engine given to those
// voices four ways. Everything per meeting is kept in the bench cache, outside
// the repository; the report prints numbers only.

const run = promisify(execFile);
const RATE = 16_000;
const FRAME_S = 0.01;

/** The Core ML runtime and model, built and fetched by hand (README, « Diarization »). */
export const COREML_DIARIZER = {
  repository: "https://github.com/predict-woo/nemotron-diarization-coreml",
  revision: "859056f01f9ff623e0236ec131a2f9cf21166623",
  modelRepository: "predict-woo/Nemotron-3-Diarization-CoreML",
  modelRevision: "593ff026dde36ceed0492a1cba7b34a9afbb68c5",
  executable: () => cachePath("src/nemotron-diarization-coreml/.build/release/nemotron-diarize"),
  bundle: () => cachePath("models/nemotron-3-diarization-coreml/Nemotron3Diarization"),
} as const;

export const DIARIZER_IDS = ["coreml-ane", "sortformer-offline", "sortformer-low-latency"] as const;
export type DiarizerId = (typeof DIARIZER_IDS)[number];

export const PASS_IDS = ["regions", "split", "timed"] as const;
export type PassId = (typeof PASS_IDS)[number];

export type DiarizedEngine = "qwen3-asr-1.7b" | "parakeet-tdt-0.6b-v3";
export const DIARIZED_ENGINES: readonly DiarizedEngine[] = [
  "qwen3-asr-1.7b",
  "parakeet-tdt-0.6b-v3",
];

interface Turn {
  readonly speaker: string;
  readonly start: number;
  readonly end: number;
}

interface Cost {
  readonly audioS: number;
  readonly wallS: number;
  readonly peakBytes: number | null;
  /** The 1-minute load average when the run began, and the highest seen during it. */
  readonly load1Start?: number;
  readonly load1Max?: number;
  /** Swap used at the end minus at the start; over 1 GB marks the cost noisy. */
  readonly swapGrowthBytes?: number;
  readonly power?: string;
}

const store = (...parts: string[]) => cachePath(join("diarization", ...parts));

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value)}\n`);
}

// ---------------------------------------------------------------------------
// The machine: power, swap, idle time, and the gate heavy passes wait behind.

async function swapUsedBytes(): Promise<number> {
  const { stdout } = await run("sysctl", ["-n", "vm.swapusage"]);
  return Number(stdout.match(/used = ([\d.]+)M/u)?.[1] ?? NaN) * 1e6;
}

/** Free, inactive and purgeable pages, from vm_stat. */
async function availableBytes(): Promise<number> {
  const { stdout } = await run("vm_stat");
  const page = Number(stdout.match(/page size of (\d+) bytes/u)?.[1] ?? 16_384);
  const pages = (name: string) =>
    Number(stdout.match(new RegExp(`Pages ${name}:\\s+(\\d+)`, "u"))?.[1] ?? 0);
  return (pages("free") + pages("inactive") + pages("purgeable")) * page;
}

/**
 * No critical in `memory_pressure -Q` nor in the kernel's level (1 normal, 2
 * warn, 4 critical); warn too when `allowWarn` is false.
 */
async function pressureFits(allowWarn: boolean): Promise<boolean> {
  const [{ stdout }, level] = await Promise.all([
    run("memory_pressure", ["-Q"]),
    run("sysctl", ["-n", "kern.memorystatus_vm_pressure_level"]),
  ]);
  const worst = allowWarn ? /critical/iu : /warn|critical/iu;
  return !worst.test(stdout) && Number(level.stdout.trim()) <= (allowWarn ? 2 : 1);
}

async function idleSeconds(): Promise<number> {
  const { stdout } = await run("ioreg", ["-c", "IOHIDSystem", "-d", "4"], {
    maxBuffer: 16 * 1024 * 1024,
  });
  const match = stdout.match(/"HIDIdleTime" = (\d+)/);
  return match?.[1] === undefined ? 0 : Number(match[1]) / 1e9;
}

async function powerSource(): Promise<string> {
  const { stdout } = await run("pmset", ["-g", "batt"]);
  return stdout.match(/'([^']+)'/)?.[1] ?? "unknown";
}

async function load1(): Promise<number> {
  const { stdout } = await run("sysctl", ["-n", "vm.loadavg"]);
  return Number(
    stdout
      .trim()
      .replace(/^\{\s*/u, "")
      .split(/\s+/u)[0],
  );
}

export interface Gate {
  readonly minIdleS: number;
  readonly minAvailableBytes: number;
  /** A running pass stops only below this, so a start at the edge does not flap. */
  readonly keepAvailableBytes: number;
  readonly maxLoad1: number;
  readonly allowPressureWarn: boolean;
}

/**
 * Téo's rule for every pass that loads a model or gives a cost. His Mac is
 * always in use, so neither idle time nor load is required: 4 GB available
 * (vm_stat) to start, 2 GB to go on, and memory pressure not critical. Each
 * cost keeps its load and swap growth, which say how noisy it is.
 */
export const HEAVY_GATE: Gate = {
  minIdleS: 0,
  minAvailableBytes: 4e9,
  keepAvailableBytes: 2e9,
  maxLoad1: Number.POSITIVE_INFINITY,
  allowPressureWarn: true,
};

/** Swap that grows by more than this during a run marks its cost noisy. */
const NOISY_SWAP_GROWTH_BYTES = 1e9;

async function gateHolds(gate: Gate, running = false): Promise<boolean> {
  const [idle, available, normal, load] = await Promise.all([
    idleSeconds(),
    availableBytes(),
    pressureFits(gate.allowPressureWarn),
    load1(),
  ]);
  return (
    idle >= gate.minIdleS &&
    available >= (running ? gate.keepAvailableBytes : gate.minAvailableBytes) &&
    normal &&
    load < gate.maxLoad1
  );
}

async function waitForGate(gate: Gate, log: (line: string) => void): Promise<void> {
  let told = false;
  while (!(await gateHolds(gate))) {
    if (!told)
      log(
        `waiting: ${gate.minIdleS} s idle, ${gate.minAvailableBytes / 1e9} GB available, pressure ${gate.allowPressureWarn ? "not critical" : "normal"}, load under ${gate.maxLoad1}`,
      );
    told = true;
    await new Promise((resolve) => setTimeout(resolve, 60_000));
  }
}

class GateFell extends Error {}

/**
 * Runs one process under `nice -n 19` (nice execs, so the child keeps its PID),
 * sampling its footprint every second. When a gate is given and falls, the
 * process is stopped by its own PID and GateFell is thrown.
 */
async function measured(
  command: string,
  args: readonly string[],
  gate: Gate | null,
  okCodes: readonly number[] = [0],
): Promise<{
  stdout: string;
  wallS: number;
  peakBytes: number | null;
  load1Start: number;
  load1Max: number;
}> {
  const load1Start = await load1();
  let load1Max = load1Start;
  const began = performance.now();
  const child = spawn("nice", ["-n", "19", command, ...args]);
  let stdout = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-4000);
  });
  let peak: number | null = null;
  let done = false;
  let fell = false;
  const sampler = (async () => {
    let tick = 0;
    while (!done) {
      if (child.pid !== undefined) {
        const bytes = await footprintBytes(child.pid);
        if (bytes !== null) peak = Math.max(peak ?? 0, bytes);
        if (tick % 5 === 4 && !done) {
          load1Max = Math.max(load1Max, await load1());
          if (gate !== null && !(await gateHolds(gate, true))) {
            fell = true;
            child.kill("SIGTERM");
            return;
          }
        }
      }
      tick += 1;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  })();
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  done = true;
  await sampler;
  if (fell) throw new GateFell(`${command} stopped: the gate fell`);
  if (code === null || !okCodes.includes(code)) {
    throw new Error(`${command} exited with ${code}: ${stderr.trim()}`);
  }
  return {
    stdout,
    wallS: (performance.now() - began) / 1000,
    peakBytes: peak,
    load1Start,
    load1Max,
  };
}

// ---------------------------------------------------------------------------
// Diarizers.

function parseRttm(text: string): Turn[] {
  return text
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((fields) => fields[0] === "SPEAKER")
    .map((fields) => {
      const start = Number(fields[3]);
      return { speaker: fields[7] ?? "?", start, end: start + Number(fields[4]) };
    });
}

async function diarizeOne(diarizer: DiarizerId, wav: string, log: (line: string) => void) {
  if (diarizer === "coreml-ane") {
    const executable = COREML_DIARIZER.executable();
    if (!existsSync(executable)) throw new Error(`no nemotron-diarize at ${executable} (README)`);
    const result = await measured(
      executable,
      ["--bundle", COREML_DIARIZER.bundle(), "-f", "rttm", wav],
      HEAVY_GATE,
    );
    return { ...result, turns: parseRttm(result.stdout) };
  }
  const model = await fetchPinned(SORTFORMER_MODEL, log);
  const mode = diarizer === "sortformer-low-latency" ? ["--streaming-mode", "low_latency"] : [];
  const result = await measured(
    await speechExecutable(),
    ["diarize", model, ...mode, "--format", "rttm", wav],
    HEAVY_GATE,
  );
  return { ...result, turns: parseRttm(result.stdout) };
}

interface DiarizationFile {
  readonly turns: readonly Turn[];
  readonly cost: Cost;
}

export async function runDiarizer(options: {
  readonly diarizer: DiarizerId;
  readonly log: (line: string) => void;
}): Promise<void> {
  const { diarizer, log } = options;
  for (const meeting of loadMeetings()) {
    const wav = wavFile(meeting.directory, mixBytes(meeting));
    for (;;) {
      await waitForGate(HEAVY_GATE, log);
      const swapBefore = await swapUsedBytes();
      const power = await powerSource();
      log(`${meeting.reference.meeting}: ${diarizer}, ${power}`);
      try {
        const { turns, wallS, peakBytes, load1Start, load1Max } = await diarizeOne(
          diarizer,
          wav,
          log,
        );
        writeJson(store(diarizer, `${meeting.reference.meeting}.json`), {
          turns,
          cost: {
            audioS: meeting.reference.durationMs / 1000,
            wallS,
            peakBytes,
            load1Start,
            load1Max,
            swapGrowthBytes: (await swapUsedBytes()) - swapBefore,
            power,
          },
        });
        break;
      } catch (error) {
        if (!(error instanceof GateFell)) throw error;
        log(`  ${error.message}; this meeting starts again once the gate holds`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// DER: 10 ms frames, no collar, overlapped speech counted, one-to-one mapping
// of hypothesis to reference speakers that maximizes the matched time.

interface DerCounts {
  readonly speech: number;
  readonly missed: number;
  readonly falseAlarm: number;
  readonly confusion: number;
}

function activity(turns: readonly Turn[], frames: number): Map<string, Uint8Array> {
  const result = new Map<string, Uint8Array>();
  for (const turn of turns) {
    let row = result.get(turn.speaker);
    if (row === undefined) {
      row = new Uint8Array(frames);
      result.set(turn.speaker, row);
    }
    const from = Math.max(0, Math.round(turn.start / FRAME_S));
    const to = Math.min(frames, Math.round(turn.end / FRAME_S));
    row.fill(1, from, to);
  }
  return result;
}

/** The best one-to-one mapping (exhaustive: a few reference speakers, at most 8 hypotheses). */
function bestMapping(matched: number[][], hypCount: number): (number | null)[] {
  let best = -1;
  let bestMap: (number | null)[] = [];
  const used = Array.from({ length: hypCount }, () => false);
  const current: (number | null)[] = [];
  const visit = (r: number, total: number) => {
    if (r === matched.length) {
      if (total > best) {
        best = total;
        bestMap = [...current];
      }
      return;
    }
    current[r] = null;
    visit(r + 1, total);
    for (let h = 0; h < hypCount; h += 1) {
      if (used[h]) continue;
      used[h] = true;
      current[r] = h;
      visit(r + 1, total + (matched[r]?.[h] ?? 0));
      used[h] = false;
    }
  };
  visit(0, 0);
  return bestMap;
}

export function diarizationError(
  reference: readonly Turn[],
  hypothesis: readonly Turn[],
  durationS: number,
): DerCounts {
  const frames = Math.ceil(durationS / FRAME_S) + 1;
  const ref = [...activity(reference, frames).values()];
  const hyp = [...activity(hypothesis, frames).values()];
  const matched = ref.map((r) =>
    hyp.map((h) => {
      let both = 0;
      for (let f = 0; f < frames; f += 1) both += (r[f] ?? 0) & (h[f] ?? 0);
      return both;
    }),
  );
  const mapping = bestMapping(matched, hyp.length);
  let speech = 0;
  let missed = 0;
  let falseAlarm = 0;
  let confusion = 0;
  for (let f = 0; f < frames; f += 1) {
    let nRef = 0;
    let nHyp = 0;
    let correct = 0;
    for (const [r, row] of ref.entries()) {
      if (row[f] !== 1) continue;
      nRef += 1;
      const h = mapping[r];
      if (h !== null && h !== undefined && hyp[h]?.[f] === 1) correct += 1;
    }
    for (const row of hyp) nHyp += row[f] ?? 0;
    speech += nRef;
    missed += Math.max(0, nRef - nHyp);
    falseAlarm += Math.max(0, nHyp - nRef);
    confusion += Math.min(nRef, nHyp) - correct;
  }
  return {
    speech: speech * FRAME_S,
    missed: missed * FRAME_S,
    falseAlarm: falseAlarm * FRAME_S,
    confusion: confusion * FRAME_S,
  };
}

/**
 * The reference: SUMM-RE's segments. Their aligned word times tile each
 * segment without gaps, so the pauses inside an utterance count as speech.
 */
const referenceTurns = (meeting: Meeting): Turn[] =>
  meeting.reference.segments.map(({ speaker, start, end }) => ({ speaker, start, end }));

// ---------------------------------------------------------------------------
// Transcription passes.

interface Token {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

interface Region {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** speech.cpp's own Sortformer speakers (regions pass). */
  readonly speakers?: readonly { speaker: number; start: number; end: number }[];
  readonly tokens?: readonly Token[];
}

interface PassFile {
  readonly regions: readonly Region[];
  /** The split pass: each piece's voice, from the diarizer it was cut by. */
  readonly pieceSpeakers?: readonly string[];
  readonly timed: boolean;
  readonly cost: Cost;
}

const weightsPath = (engine: DiarizedEngine, log: (line: string) => void) =>
  fetchPinned(PROBE_WEIGHTS[engine], log);

/**
 * speech.cpp's region pipeline, as `asr meetings` runs it. Its regions carry
 * no token times (speech.cpp 0.9.3 gives tokens only for whole files), so
 * the timed pass gives them.
 */
async function regionsPass(engine: DiarizedEngine, wav: string, log: (line: string) => void) {
  const result = await measured(
    await speechExecutable(),
    [
      "asr",
      await weightsPath(engine, log),
      "--vad",
      await fetchPinned(SILERO_VAD, log),
      "--diarize",
      await fetchPinned(SORTFORMER_MODEL, log),
      "--format",
      "json",
      wav,
    ],
    HEAVY_GATE,
    [0, 3],
  );
  const parsed = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}") as {
    regions?: Region[];
  };
  const regions = parsed.regions ?? [];
  return {
    regions,
    timed: regions.some((region) => (region.tokens?.length ?? 0) > 0),
    wallS: result.wallS,
    peakBytes: result.peakBytes,
    load1Start: result.load1Start,
    load1Max: result.load1Max,
  };
}

/**
 * Cuts each speech region where the main voice changes: a frame keeps the
 * voice of the frame before while that voice still speaks (so an overlap goes
 * to whoever held the floor), else takes the voice that speaks most in the
 * second around it; frames with no voice stay with their neighbours, and
 * pieces under half a second join the piece before.
 */
export function splitAtVoices(
  regions: readonly { start: number; end: number }[],
  turns: readonly Turn[],
  durationS: number,
  minPieceS = 0.5,
): { start: number; end: number; speaker: string }[] {
  const frames = Math.ceil(durationS / FRAME_S) + 1;
  const rows = [...activity(turns, frames).entries()];
  const near = (row: Uint8Array, f: number) => {
    let sum = 0;
    for (let g = Math.max(0, f - 50); g < Math.min(frames, f + 50); g += 1) sum += row[g] ?? 0;
    return sum;
  };
  const pieces: { start: number; end: number; speaker: string }[] = [];
  for (const region of regions) {
    const from = Math.max(0, Math.round(region.start / FRAME_S));
    const to = Math.min(frames, Math.round(region.end / FRAME_S));
    const labels: (string | null)[] = [];
    let current: string | null = null;
    for (let f = from; f < to; f += 1) {
      const active = rows.filter(([, row]) => row[f] === 1);
      if (current !== null && active.some(([speaker]) => speaker === current)) {
        labels.push(current);
        continue;
      }
      if (active.length > 0) {
        current = active.toSorted((a, b) => near(b[1], f) - near(a[1], f))[0]?.[0] ?? null;
      }
      labels.push(current);
    }
    const first = labels.find((label) => label !== null) ?? "?";
    const runs: { start: number; end: number; speaker: string }[] = [];
    labels.forEach((label, i) => {
      const speaker = label ?? first;
      const last = runs.at(-1);
      if (last !== undefined && last.speaker === speaker) last.end = (from + i + 1) * FRAME_S;
      else runs.push({ start: (from + i) * FRAME_S, end: (from + i + 1) * FRAME_S, speaker });
    });
    const merged: typeof runs = [];
    for (const piece of runs) {
      const last = merged.at(-1);
      if (
        last !== undefined &&
        (piece.end - piece.start < minPieceS || last.speaker === piece.speaker)
      ) {
        last.end = piece.end;
      } else if (last !== undefined && last.end - last.start < minPieceS) {
        last.end = piece.end;
        last.speaker = piece.speaker;
      } else merged.push({ ...piece });
    }
    pieces.push(...merged);
  }
  return pieces;
}

function pieceWav(pcm: Buffer, start: number, end: number): Buffer {
  const from = Math.max(0, Math.floor(start * RATE)) * 2;
  const to = Math.min(pcm.byteLength, Math.ceil(end * RATE) * 2);
  const data = pcm.subarray(from, to);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.byteLength, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.byteLength, 40);
  return Buffer.concat([header, data]);
}

/**
 * Silero's regions, each transcribed alone as a file. Cut at a diarizer's
 * voice changes (the split pass), or whole with the engine's token times
 * (the timed pass, which only Parakeet can give: Qwen3-ASR refuses
 * `--timestamps`).
 */
async function piecesPass(
  engine: DiarizedEngine,
  cutBy: DiarizerId | null,
  meeting: Meeting,
  wav: string,
  log: (line: string) => void,
) {
  let turns: readonly Turn[] = [];
  if (cutBy !== null) {
    const turnsPath = store(cutBy, `${meeting.reference.meeting}.json`);
    if (!existsSync(turnsPath)) throw new Error(`run \`asr diarize --diarizer ${cutBy}\` first`);
    turns = readJson<DiarizationFile>(turnsPath).turns;
  }
  const speech = await speechExecutable();
  const vad = await measured(
    speech,
    ["vad", await fetchPinned(SILERO_VAD, log), "--format", "json", wav],
    HEAVY_GATE,
  );
  const vadRegions =
    (JSON.parse(vad.stdout.trim().split("\n").at(-1) ?? "{}") as { regions?: Region[] }).regions ??
    [];
  const durationS = meeting.reference.durationMs / 1000;
  const pieces =
    cutBy === null
      ? vadRegions.map((region) => ({ start: region.start, end: region.end, speaker: "?" }))
      : splitAtVoices(vadRegions, turns, durationS);
  // Pieces of the meeting's mix, in a temporary folder removed at once.
  const work = mkdtempSync(cachePath("tmp-pieces-"));
  try {
    const pcm = mixBytes(meeting);
    const files = pieces.map((piece, i) => {
      const path = join(work, `${String(i).padStart(5, "0")}.wav`);
      writeFileSync(path, pieceWav(pcm, piece.start, piece.end));
      return path;
    });
    const asr = await measured(
      speech,
      [
        "asr",
        await weightsPath(engine, log),
        ...(cutBy === null ? ["--timestamps"] : []),
        "--format",
        "json",
        ...files,
      ],
      HEAVY_GATE,
      [0, 3],
    );
    const answers = new Map<string, { text?: string; tokens?: Token[] }>();
    for (const line of asr.stdout.trim().split("\n")) {
      if (line.trim() === "") continue;
      const object = JSON.parse(line) as { file?: string; text?: string; tokens?: Token[] };
      if (object.file !== undefined) answers.set(object.file, object);
    }
    const regions: Region[] = pieces.map((piece, i) => {
      const answer = answers.get(files[i] ?? "");
      // Token times are relative to the piece; the meeting's clock adds its start.
      const tokens = answer?.tokens?.map((token) => ({
        text: token.text,
        start: piece.start + token.start,
        end: piece.start + token.end,
      }));
      return {
        start: piece.start,
        end: piece.end,
        text: answer?.text ?? "",
        ...(tokens === undefined ? {} : { tokens }),
      };
    });
    return {
      regions,
      ...(cutBy === null ? {} : { pieceSpeakers: pieces.map((piece) => piece.speaker) }),
      timed: regions.some((region) => (region.tokens?.length ?? 0) > 0),
      wallS: vad.wallS + asr.wallS,
      peakBytes: Math.max(vad.peakBytes ?? 0, asr.peakBytes ?? 0) || null,
      load1Start: vad.load1Start,
      load1Max: Math.max(vad.load1Max, asr.load1Max),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Where a pass keeps each meeting: the split pass once per diarizer. */
const passStore = (engine: DiarizedEngine, pass: PassId, diarizer: DiarizerId) =>
  pass === "split" ? `${engine}-split-${diarizer}` : `${engine}-${pass}`;

export async function runPass(options: {
  readonly engine: DiarizedEngine;
  readonly pass: PassId;
  /** The voices the split pass cuts at. */
  readonly diarizer: DiarizerId;
  readonly log: (line: string) => void;
}): Promise<void> {
  const { engine, pass, diarizer, log } = options;
  if (pass === "timed" && engine === "qwen3-asr-1.7b") {
    throw new Error("Qwen3-ASR gives no token times (speech.cpp refuses --timestamps for it)");
  }
  for (const meeting of loadMeetings()) {
    const out = store(passStore(engine, pass, diarizer), `${meeting.reference.meeting}.json`);
    if (existsSync(out)) continue;
    const wav = wavFile(meeting.directory, mixBytes(meeting));
    for (;;) {
      await waitForGate(HEAVY_GATE, log);
      const swapBefore = await swapUsedBytes();
      const power = await powerSource();
      log(`${meeting.reference.meeting}: ${engine} (${pass}, ${diarizer}), ${power}`);
      try {
        const result =
          pass === "regions"
            ? await regionsPass(engine, wav, log)
            : await piecesPass(engine, pass === "split" ? diarizer : null, meeting, wav, log);
        writeJson(out, {
          regions: result.regions,
          ...("pieceSpeakers" in result ? { pieceSpeakers: result.pieceSpeakers } : {}),
          timed: result.timed,
          cost: {
            audioS: meeting.reference.durationMs / 1000,
            wallS: result.wallS,
            peakBytes: result.peakBytes,
            load1Start: result.load1Start,
            load1Max: result.load1Max,
            swapGrowthBytes: (await swapUsedBytes()) - swapBefore,
            power,
          },
        });
        break;
      } catch (error) {
        if (!(error instanceof GateFell)) throw error;
        log(`  ${error.message}; this meeting starts again once the gate holds`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Giving words to voices.

interface TimedWord {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

/**
 * The region's words with times: from the engine's tokens when it times them
 * (a token that begins with a space begins a word), else spread over the
 * region by their length in characters (an approximation, flagged as such).
 */
export function regionWords(region: Region): { words: TimedWord[]; interpolated: boolean } {
  const tokens = (region.tokens ?? []).filter(
    (token) => Number.isFinite(token.start) && Number.isFinite(token.end),
  );
  if (tokens.length > 0) {
    const words: { text: string; start: number; end: number }[] = [];
    for (const token of tokens) {
      const last = words.at(-1);
      if (last === undefined || /^\s/u.test(token.text) || /\s$/u.test(last.text)) {
        words.push({ text: token.text, start: token.start, end: token.end });
      } else {
        last.text += token.text;
        last.end = token.end;
      }
    }
    return {
      words: words
        .map((word) => ({ ...word, text: word.text.trim() }))
        .filter((word) => word.text !== ""),
      interpolated: false,
    };
  }
  const raw = region.text.split(/\s+/u).filter((word) => word !== "");
  const weights = raw.map((word) => word.length + 1);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const span = region.end - region.start;
  let at = 0;
  return {
    words: raw.map((text, i) => {
      const start = region.start + (span * at) / total;
      at += weights[i] ?? 0;
      return { text, start, end: region.start + (span * at) / total };
    }),
    interpolated: true,
  };
}

/** The voice that speaks most over [start, end], else the nearest turn's. */
function voiceAt(turns: readonly Turn[], start: number, end: number): string {
  const time = new Map<string, number>();
  for (const turn of turns) {
    const overlap = Math.min(end, turn.end) - Math.max(start, turn.start);
    if (overlap > 0) time.set(turn.speaker, (time.get(turn.speaker) ?? 0) + overlap);
  }
  const [best] = [...time.entries()].toSorted((a, b) => b[1] - a[1]);
  if (best !== undefined) return best[0];
  const middle = (start + end) / 2;
  let nearest: Turn | undefined;
  let distance = Infinity;
  for (const turn of turns) {
    const d = middle < turn.start ? turn.start - middle : middle > turn.end ? middle - turn.end : 0;
    if (d < distance) {
      distance = d;
      nearest = turn;
    }
  }
  return nearest?.speaker ?? "?";
}

/** Consecutive words of one voice, broken by a pause over a second. */
function segmentsByWord(words: readonly (TimedWord & { speaker: string })[]): HypothesisSegment[] {
  const segments: { speaker: string; start: number; end: number; text: string }[] = [];
  for (const word of words) {
    const last = segments.at(-1);
    if (last !== undefined && last.speaker === word.speaker && word.start - last.end <= 1) {
      last.end = word.end;
      last.text += ` ${word.text}`;
    } else segments.push({ ...word });
  }
  return segments;
}

export type VariantId =
  | "region-majority:sortformer-offline"
  | "region-majority:coreml-ane"
  | "word-time:sortformer-offline"
  | "word-time:coreml-ane"
  | "split:sortformer-offline"
  | "split:coreml-ane";

export const VARIANT_IDS: readonly VariantId[] = [
  "region-majority:sortformer-offline",
  "region-majority:coreml-ane",
  "word-time:sortformer-offline",
  "word-time:coreml-ane",
  "split:sortformer-offline",
  "split:coreml-ane",
];

function variantSegments(
  variant: VariantId,
  passFile: PassFile,
  turnsOf: (diarizer: DiarizerId) => readonly Turn[],
): { segments: HypothesisSegment[]; interpolated: boolean } {
  if (variant.startsWith("split:")) {
    return {
      segments: passFile.regions.map((region, i) => ({
        speaker: passFile.pieceSpeakers?.[i] ?? "?",
        start: region.start,
        end: region.end,
        text: region.text,
      })),
      interpolated: false,
    };
  }
  if (variant === "region-majority:sortformer-offline") {
    // speech.cpp's own answer, as `asr meetings` scores it.
    return {
      segments: passFile.regions.map((region) => {
        const time = new Map<number, number>();
        for (const part of region.speakers ?? []) {
          time.set(part.speaker, (time.get(part.speaker) ?? 0) + (part.end - part.start));
        }
        const [best] = [...time.entries()].toSorted((a, b) => b[1] - a[1]);
        return {
          speaker: best === undefined ? "?" : `S${best[0]}`,
          start: region.start,
          end: region.end,
          text: region.text,
        };
      }),
      interpolated: false,
    };
  }
  const [kind, diarizer] = variant.split(":") as ["region-majority" | "word-time", DiarizerId];
  const turns = turnsOf(diarizer);
  if (kind === "region-majority") {
    return {
      segments: passFile.regions.map((region) => ({
        speaker: voiceAt(turns, region.start, region.end),
        start: region.start,
        end: region.end,
        text: region.text,
      })),
      interpolated: false,
    };
  }
  let interpolated = false;
  const words = passFile.regions.flatMap((region) => {
    const timed = regionWords(region);
    interpolated ||= timed.interpolated && timed.words.length > 0;
    return timed.words.map((word) => ({ ...word, speaker: voiceAt(turns, word.start, word.end) }));
  });
  return { segments: segmentsByWord(words), interpolated };
}

// ---------------------------------------------------------------------------
// The report: numbers only.

interface VariantScore {
  readonly engine: DiarizedEngine;
  readonly variant: VariantId;
  readonly interpolated: boolean;
  readonly wer: ErrorCounts & { readonly rate: number | null };
  readonly cpwer: MeetEvalScore;
  readonly tcpwer: MeetEvalScore;
  readonly perMeetingTcpwer: Record<string, number>;
  readonly speakersFound: Record<string, number>;
}

const percent = (rate: number | null | undefined) =>
  rate === null || rate === undefined || !Number.isFinite(rate)
    ? "–"
    : `${(rate * 100).toFixed(1)} %`;
const gb = (bytes: number | null | undefined) =>
  bytes === null || bytes === undefined ? "–" : `${(bytes / 1e9).toFixed(2)} GB`;

function costOf(costs: readonly Cost[]) {
  const audio = costs.reduce((sum, cost) => sum + cost.audioS, 0);
  const wall = costs.reduce((sum, cost) => sum + cost.wallS, 0);
  const peak = costs.reduce<number | null>(
    (max, cost) => (cost.peakBytes === null ? max : Math.max(max ?? 0, cost.peakBytes)),
    null,
  );
  const loads = costs.map((cost) => cost.load1Max);
  const load1Max = loads.every((value) => value !== undefined) ? Math.max(...loads) : null;
  const growths = costs.map((cost) => cost.swapGrowthBytes);
  const swapGrowthMax = growths.every((value) => value !== undefined) ? Math.max(...growths) : null;
  return {
    audioS: audio,
    wallS: wall,
    rtfx: wall > 0 ? audio / wall : 0,
    peakBytes: peak,
    load1Max,
    swapGrowthMax,
  };
}

const load = (value: number | null) => (value === null ? "not recorded" : value.toFixed(1));
const swapGrowth = (bytes: number | null) =>
  bytes === null
    ? "not recorded"
    : `${(bytes / 1e9).toFixed(2)} GB${bytes > NOISY_SWAP_GROWTH_BYTES ? " (noisy)" : ""}`;

export async function diarizationReport(log: (line: string) => void): Promise<string> {
  const meetings = loadMeetings();
  const lines: string[] = [];
  const turnsCache = new Map<string, Turn[]>();
  const turnsOf = (diarizer: DiarizerId, meeting: string): Turn[] => {
    const key = `${diarizer}/${meeting}`;
    let turns = turnsCache.get(key);
    if (turns === undefined) {
      turns = [...readJson<DiarizationFile>(store(diarizer, `${meeting}.json`)).turns];
      turnsCache.set(key, turns);
    }
    return turns;
  };

  // 1. DER per diarizer.
  {
    lines.push(
      "| Diarizer | DER | Missed | False alarm | Confusion | Speakers found / true (≥ 10 s) | RTFx | Peak | Load (1 min, max) | Swap growth (max) |",
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    );
    const perMeetingDer: Record<string, Record<string, number>> = {};
    for (const diarizer of DIARIZER_IDS) {
      if (!existsSync(store(diarizer, `${meetings[0]?.reference.meeting}.json`))) continue;
      const totals = { speech: 0, missed: 0, falseAlarm: 0, confusion: 0 };
      const found: string[] = [];
      const costs: Cost[] = [];
      for (const meeting of meetings) {
        const id = meeting.reference.meeting;
        const file = readJson<DiarizationFile>(store(diarizer, `${id}.json`));
        costs.push(file.cost);
        const der = diarizationError(
          referenceTurns(meeting),
          file.turns,
          meeting.reference.durationMs / 1000,
        );
        totals.speech += der.speech;
        totals.missed += der.missed;
        totals.falseAlarm += der.falseAlarm;
        totals.confusion += der.confusion;
        (perMeetingDer[id] ??= {})[diarizer] =
          (der.missed + der.falseAlarm + der.confusion) / der.speech;
        const talk = new Map<string, number>();
        for (const turn of file.turns)
          talk.set(turn.speaker, (talk.get(turn.speaker) ?? 0) + turn.end - turn.start);
        const trueCount = new Set(meeting.reference.segments.map((s) => s.speaker)).size;
        found.push(`${[...talk.values()].filter((t) => t >= 10).length}/${trueCount}`);
      }
      const cost = costOf(costs);
      const share = (value: number) => percent(value / totals.speech);
      lines.push(
        `| ${diarizer} | ${share(totals.missed + totals.falseAlarm + totals.confusion)} | ${share(totals.missed)} | ${share(totals.falseAlarm)} | ${share(totals.confusion)} | ${found.join(" ")} | ${cost.rtfx.toFixed(1)}× | ${gb(cost.peakBytes)} | ${load(cost.load1Max)} | ${swapGrowth(cost.swapGrowthMax)} |`,
      );
    }
    lines.push("", "Per meeting, DER:", "");
    const shown = DIARIZER_IDS.filter((d) => Object.values(perMeetingDer).some((row) => d in row));
    lines.push(
      `| Meeting | ${shown.join(" | ")} |`,
      `| --- | ${shown.map(() => "---").join(" | ")} |`,
    );
    for (const [id, row] of Object.entries(perMeetingDer)) {
      lines.push(`| ${id} | ${shown.map((d) => percent(row[d])).join(" | ")} |`);
    }
    lines.push("");
  }

  // 2. Words given to voices.
  const scores: VariantScore[] = [];
  const passCosts: {
    engine: DiarizedEngine;
    pass: PassId;
    /** The diarizer the split pass cut by; the regions pass runs speech.cpp's own. */
    diarizer: DiarizerId | null;
    cost: ReturnType<typeof costOf>;
  }[] = [];
  const work = mkdtempSync(cachePath("tmp-score-"));
  try {
    for (const engine of DIARIZED_ENGINES) {
      for (const variant of VARIANT_IDS) {
        const [kind, diarizer] = variant.split(":") as [string, DiarizerId];
        const passFiles = (pass: PassId) =>
          meetings.map((meeting) =>
            store(passStore(engine, pass, diarizer), `${meeting.reference.meeting}.json`),
          );
        // Word times come from the timed pass where the engine gives them,
        // else from the regions pass, spread by length (flagged).
        const timedFiles = passFiles("timed");
        const files =
          kind === "split"
            ? passFiles("split")
            : kind === "word-time" && timedFiles.every((file) => existsSync(file))
              ? timedFiles
              : passFiles("regions");
        if (!files.every((file) => existsSync(file))) continue;
        log(`scoring ${engine} ${variant}`);
        const hypotheses = meetings.map((meeting, i) => {
          const passFile = readJson<PassFile>(files[i] ?? "");
          return {
            meeting,
            ...variantSegments(variant, passFile, (d) => turnsOf(d, meeting.reference.meeting)),
          };
        });
        const refPath = join(work, "ref.json");
        const hypPath = join(work, "hyp.json");
        writeFileSync(
          refPath,
          JSON.stringify(
            meetings.flatMap((m) => segLst(m.reference.meeting, m.reference.segments)),
          ),
        );
        writeFileSync(
          hypPath,
          JSON.stringify(
            hypotheses.flatMap((h) => segLst(h.meeting.reference.meeting, h.segments)),
          ),
        );
        const tcp = await meeteval("tcpwer", refPath, hypPath, work);
        const cp = await meeteval("cpwer", refPath, hypPath, work);
        const ordered = (segments: readonly { start: number; text: string }[]) =>
          segments.toSorted((a, b) => a.start - b.start).flatMap((s) => scoringWords(s.text));
        const wer = sumErrorCounts(
          hypotheses.map((h) =>
            wordErrorRate(ordered(h.meeting.reference.segments), ordered(h.segments), {
              alignment: false,
            }),
          ),
        );
        scores.push({
          engine,
          variant,
          interpolated: hypotheses.some((h) => h.interpolated),
          wer,
          cpwer: cp.average,
          tcpwer: tcp.average,
          perMeetingTcpwer: Object.fromEntries(
            Object.entries(tcp.perMeeting).map(([id, score]) => [id, score.errorRate]),
          ),
          speakersFound: Object.fromEntries(
            hypotheses.map((h) => [
              h.meeting.reference.meeting,
              new Set(h.segments.map((s) => s.speaker).filter((s) => s !== "?")).size,
            ]),
          ),
        });
      }
      for (const [pass, diarizer] of [
        ["regions", null],
        ["timed", null],
        ["split", "sortformer-offline"],
        ["split", "coreml-ane"],
      ] as const) {
        const files = meetings.map((m) =>
          store(passStore(engine, pass, diarizer ?? "coreml-ane"), `${m.reference.meeting}.json`),
        );
        if (!files.every((file) => existsSync(file))) continue;
        passCosts.push({
          engine,
          pass,
          diarizer,
          cost: costOf(files.map((file) => readJson<PassFile>(file).cost)),
        });
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  lines.push(
    "",
    "| Engine | Speakers from | WER | Deleted | Inserted | cpWER | tcpWER |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const score of scores) {
    const ref = score.wer.refLength;
    lines.push(
      `| ${score.engine} | ${score.variant}${score.interpolated ? " (times interpolated)" : ""} | ${percent(score.wer.rate)} | ${percent(score.wer.deletions / ref)} | ${percent(score.wer.insertions / ref)} | ${percent(score.cpwer.errorRate)} | ${percent(score.tcpwer.errorRate)} |`,
    );
  }
  if (scores.length > 0) {
    const ids = meetings.map((m) => m.reference.meeting);
    lines.push(
      "",
      "Per meeting, tcpWER:",
      "",
      `| Engine · speakers | ${ids.join(" | ")} |`,
      `| --- | ${ids.map(() => "---").join(" | ")} |`,
    );
    for (const score of scores) {
      lines.push(
        `| ${score.engine} · ${score.variant} | ${ids.map((id) => percent(score.perMeetingTcpwer[id])).join(" | ")} |`,
      );
    }
  }
  // The pair: the diarizer, then the pass (in a row, peaks do not add; at
  // once, they would). The regions pass runs speech.cpp's Sortformer inside.
  const diarizerCost = (diarizer: DiarizerId) => {
    const files = meetings.map((m) => store(diarizer, `${m.reference.meeting}.json`));
    return files.every((file) => existsSync(file))
      ? costOf(files.map((file) => readJson<DiarizationFile>(file).cost))
      : null;
  };
  lines.push(
    "",
    "| Engine | Pass | RTFx (pass) | Peak (pass) | RTFx with its diarizer | Peak in a row / at once | Wall | Load (1 min, max) | Swap growth (max) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const { engine, pass, diarizer, cost } of passCosts) {
    const voices = diarizer === null ? null : diarizerCost(diarizer);
    const pairRtfx = voices === null ? null : cost.audioS / (cost.wallS + voices.wallS);
    const together =
      voices === null
        ? "–"
        : `${gb(Math.max(cost.peakBytes ?? 0, voices.peakBytes ?? 0))} / ${gb((cost.peakBytes ?? 0) + (voices.peakBytes ?? 0))}`;
    lines.push(
      `| ${engine} | ${pass}${diarizer === null ? "" : ` (${diarizer})`} | ${cost.rtfx.toFixed(1)}× | ${gb(cost.peakBytes)} | ${pairRtfx === null ? "–" : `${pairRtfx.toFixed(1)}×`} | ${together} | ${(cost.wallS / 60).toFixed(1)} min | ${load(cost.load1Max)} | ${swapGrowth(cost.swapGrowthMax)} |`,
    );
  }
  return lines.join("\n");
}
