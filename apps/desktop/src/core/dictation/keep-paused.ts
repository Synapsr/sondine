import { closeSync, fsyncSync, mkdirSync, openSync, readSync, rmSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ImportedChunk } from "@sondine/db";
import { crc32 } from "../audio/pcm-io";
import { SAMPLE_RATE } from "./pieces";

// A dictation made during a pause (ADR 056, amended 2026-12-10): the helper's
// file for it, from the shortcut's press to its end and nothing else, copied
// into the archive in 2 s blocks as an imported recording is, so its episode
// plays, is redone and expires as any dictation.

/** Samples per archive block: 2 s, as the helper commits. */
const BLOCK_SAMPLES = 2 * SAMPLE_RATE;
/** The archive and spool folder these runs use (`<root>/dictations/<uid>/0001.pcm`). */
const TRACK_DIR = "dictations";

export interface ArchivedDictation {
  readonly sampleCount: number;
  readonly archiveRelPath: string;
  readonly spoolRelPath: string;
  readonly chunks: readonly ImportedChunk[];
  /** The archive file, removed again if its rows cannot be written. */
  readonly path: string;
}

/**
 * Copies the first `samples` of the dictation's file into the archive; null
 * when it holds none. Synchronous: the file goes right after.
 */
export function archiveDictation(
  source: string,
  samples: number,
  paths: { readonly dataDir: string; readonly archiveDir: string; readonly spoolDir: string },
  uid: string,
): ArchivedDictation | null {
  const archiveRelPath = `${paths.archiveDir}/${TRACK_DIR}/${uid}/0001.pcm`;
  const path = join(paths.dataDir, archiveRelPath);
  const input = openSync(source, "r");
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const out = openSync(path, "w", 0o600);
    const chunks: ImportedChunk[] = [];
    let sampleStart = 0;
    try {
      const block = Buffer.alloc(BLOCK_SAMPLES * 2);
      while (sampleStart < samples) {
        const wanted = Math.min(BLOCK_SAMPLES, samples - sampleStart) * 2;
        const read = readSync(input, block, 0, wanted, sampleStart * 2);
        const whole = read - (read % 2);
        if (whole === 0) break;
        const bytes = block.subarray(0, whole);
        writeSync(out, bytes, 0, whole, sampleStart * 2);
        chunks.push({
          sampleStart,
          sampleCount: whole / 2,
          byteOffset: sampleStart * 2,
          crc32: crc32(bytes),
        });
        sampleStart += whole / 2;
      }
      fsyncSync(out);
    } finally {
      closeSync(out);
    }
    if (sampleStart === 0) {
      rmSync(dirname(path), { recursive: true, force: true });
      return null;
    }
    return {
      sampleCount: sampleStart,
      archiveRelPath,
      spoolRelPath: `${paths.spoolDir}/${TRACK_DIR}/${uid}/0001.pcm`,
      chunks,
      path,
    };
  } catch (error) {
    rmSync(dirname(path), { recursive: true, force: true });
    throw error;
  } finally {
    closeSync(input);
  }
}
