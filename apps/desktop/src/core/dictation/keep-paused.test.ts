import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { crc32 } from "../audio/pcm-io";
import { archiveDictation } from "./keep-paused";
import { synthetic } from "./synthetic-audio";

// A dictation made during a pause keeps its audio (ADR 056, amended
// 2026-12-10): the helper's file, copied into the archive in 2 s blocks.

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sondine-keep-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const paths = () => ({ dataDir: dir, archiveDir: "archive", spoolDir: "spool" });

describe("a dictation's file, archived", () => {
  it("copies what was said, in 2 s blocks with their CRC, and nothing past it", () => {
    const audio = synthetic([
      ["speech", 3_000],
      ["silence", 500],
    ]);
    const source = join(dir, "dictation.pcm");
    // The helper's file may already hold a little more than it said.
    writeFileSync(source, Buffer.from(new Int16Array([...audio, 7, 7, 7]).buffer));
    const archived = archiveDictation(source, audio.length, paths(), "uid");
    expect(archived).not.toBeNull();
    if (archived === null) return;
    expect(archived.archiveRelPath).toBe("archive/dictations/uid/0001.pcm");
    expect(archived.spoolRelPath).toBe("spool/dictations/uid/0001.pcm");
    expect(archived.sampleCount).toBe(audio.length);
    expect(archived.chunks.map((chunk) => [chunk.sampleStart, chunk.sampleCount])).toEqual([
      [0, 32_000],
      [32_000, audio.length - 32_000],
    ]);
    const bytes = readFileSync(archived.path);
    expect(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2)).toEqual(audio);
    for (const chunk of archived.chunks) {
      const block = bytes.subarray(chunk.byteOffset, chunk.byteOffset + chunk.sampleCount * 2);
      expect(chunk.crc32).toBe(crc32(block));
    }
  });

  it("keeps nothing of an empty file", () => {
    const source = join(dir, "empty.pcm");
    writeFileSync(source, Buffer.alloc(0));
    expect(archiveDictation(source, 16_000, paths(), "none")).toBeNull();
    expect(existsSync(join(dir, "archive", "dictations", "none"))).toBe(false);
  });
});
