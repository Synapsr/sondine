import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, utimesSync, writeSync } from "node:fs";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import {
  ENVELOPE_FRAME_SAMPLES,
  SAMPLE_RATE,
  SPOOL_FORMAT,
  SPOOL_FORMAT_VERSION,
} from "@sondine/protocol";

/**
 * The shape of a spool after months of use, as the helper found it at start before retention
 * erased the folders of spent runs (ADR 016, amended 2026-12-29): most runs keep only their
 * manifests (retention unlinked their PCM), a few still hold PCM. Everything is generated:
 * the PCM is seeded noise, nobody's audio.
 */
export interface SpoolShape {
  /** Runs whose every PCM file is gone. */
  readonly oldRuns: number;
  /** Runs whose newest file still has its PCM. */
  readonly liveRuns: number;
  /** Commits (2 s each, with an envelope line) in a run's newest file. */
  readonly commitsPerFile: number;
  /** Share of runs that also have a full 10 min file before the newest one. */
  readonly olderFileShare: number;
  readonly seed: number;
}

export const DEFAULT_SHAPE: Omit<SpoolShape, "oldRuns"> = {
  // Measured on the maintainer's Mac: 89 runs with PCM, newest manifests about 42 KB, a
  // quarter of the runs rotated at least once.
  liveRuns: 89,
  commitsPerFile: 33,
  olderFileShare: 0.24,
  seed: 1,
};

const COMMIT_SAMPLES = 32_000;
const ROTATION_SAMPLES = 9_600_000;
const TRACKS = ["input-BuiltInMicrophoneDevice", "system-other", "app-com.example.player"];

export interface SpoolSummary {
  readonly runs: number;
  readonly manifests: number;
  readonly manifestBytes: number;
  readonly pcmFiles: number;
  readonly pcmBytes: number;
}

/** A small deterministic generator (mulberry32). */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function line(record: Record<string, unknown>): string {
  return `${JSON.stringify(record)}\n`;
}

const anchor = (sample: number) => {
  const ns = 1_000_000_000_000 + Math.round((sample / SAMPLE_RATE) * 1e9);
  return { hostTicks: String(Math.round((ns * 3) / 125)), continuousNs: String(ns) };
};

/** One envelope line per commit: one -60 dBFS frame per 10 ms. */
function envelopeLine(sampleIndex: number): string {
  const count = COMMIT_SAMPLES / ENVELOPE_FRAME_SAMPLES;
  const values = Buffer.alloc(count * 4);
  for (let i = 0; i < count; i += 1) values.writeFloatLE(-60, i * 4);
  return line({
    type: "envelope",
    sampleIndex,
    frameSamples: ENVELOPE_FRAME_SAMPLES,
    count,
    encoding: "f32le-base64",
    data: values.toString("base64"),
  });
}

/**
 * Writes one PCM file's manifest (and the PCM itself when `withPcm`) and returns the bytes
 * written. Commits carry the CRC of seeded noise, so a file with its PCM verifies.
 */
function writeFile(
  directory: string,
  header: { sessionId: string; trackKey: string; runId: string },
  sequence: number,
  commits: number,
  withPcm: boolean,
  next: () => number,
): { manifest: number; pcm: number } {
  const name = String(sequence).padStart(4, "0");
  const startSample = sequence * ROTATION_SAMPLES;
  let manifest = line({
    type: "header",
    format: SPOOL_FORMAT,
    version: SPOOL_FORMAT_VERSION,
    ...header,
    epoch: 1,
    file: `${name}.pcm`,
    sequence,
    startSample,
    rate: SAMPLE_RATE,
    channels: 1,
    sampleFormat: "s16le",
    timebase: { numer: 125, denom: 3 },
    anchor: { ...anchor(startSample), wallNs: "1793610000000000000" },
    helperVersion: "0.30.0",
  });
  const block = Buffer.alloc(COMMIT_SAMPLES * 2);
  const pcm = withPcm ? openSync(join(directory, `${name}.pcm`), "w") : -1;
  let offset = 0;
  for (let seq = 0; seq < commits; seq += 1) {
    // Without PCM the CRC is never checked: no need to make the noise.
    let crc = Math.floor(next() * 4_294_967_296);
    if (pcm >= 0) {
      for (let i = 0; i < COMMIT_SAMPLES; i += 1)
        block.writeInt16LE(Math.round((next() - 0.5) * 64), i * 2);
      writeSync(pcm, block, 0, block.length, offset);
      crc = crc32(block);
    }
    const sampleIndex = startSample + seq * COMMIT_SAMPLES;
    offset += block.length;
    manifest += line({
      type: "commit",
      seq,
      epoch: 1,
      committedOffset: offset,
      sampleIndex,
      sampleCount: COMMIT_SAMPLES,
      crc32: crc,
      at: anchor(sampleIndex + COMMIT_SAMPLES),
    });
    manifest += envelopeLine(sampleIndex);
  }
  if (pcm >= 0) closeSync(pcm);
  const descriptor = openSync(join(directory, `${name}.jsonl`), "w");
  const bytes = Buffer.from(manifest);
  writeSync(descriptor, bytes);
  closeSync(descriptor);
  return { manifest: bytes.length, pcm: withPcm ? offset : 0 };
}

/** Fills `spoolRoot` (`<data>/spool`) with `shape`'s runs. */
export function writeSyntheticSpool(spoolRoot: string, shape: SpoolShape): SpoolSummary {
  const next = random(shape.seed);
  const sessionId = randomUUID();
  let manifests = 0;
  let manifestBytes = 0;
  let pcmFiles = 0;
  let pcmBytes = 0;
  const runs = shape.oldRuns + shape.liveRuns;
  // Runs ended a day ago or more: their folders have not changed since.
  const ended = new Date(Date.now() - 86_400_000);
  for (let run = 0; run < runs; run += 1) {
    const live = run >= shape.oldRuns;
    const track = TRACKS[run % TRACKS.length] ?? "system-other";
    const runId = randomUUID();
    const directory = join(spoolRoot, track, runId);
    mkdirSync(directory, { recursive: true });
    const header = { sessionId, trackKey: track.replace("-", ":"), runId };
    const files = next() < shape.olderFileShare ? 2 : 1;
    for (let sequence = 0; sequence < files; sequence += 1) {
      const newest = sequence === files - 1;
      // An earlier file was evicted with the rest of an old run; a live run keeps the newest.
      const withPcm = live && newest;
      const written = writeFile(
        directory,
        header,
        sequence,
        newest ? shape.commitsPerFile : ROTATION_SAMPLES / COMMIT_SAMPLES,
        withPcm,
        next,
      );
      manifests += 1;
      manifestBytes += written.manifest;
      if (withPcm) {
        pcmFiles += 1;
        pcmBytes += written.pcm;
      }
    }
    utimesSync(directory, ended, ended);
  }
  return { runs, manifests, manifestBytes, pcmFiles, pcmBytes };
}
