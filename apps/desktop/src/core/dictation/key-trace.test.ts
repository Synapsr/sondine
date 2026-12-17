import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fileKeyTrace, KEY_TRACE_ROTATE_BYTES } from "./key-trace";

let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const lines = (path: string) =>
  readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as unknown);

describe("the dictation key's trace", () => {
  it("keeps each category with its time, and what main dropped as a count", () => {
    dir = mkdtempSync(join(tmpdir(), "key-trace-"));
    const path = join(dir, "diagnostics", "dictation-key.jsonl");
    const trace = fileKeyTrace(path, () => 1_000);
    trace.record({ category: "press-short", dropped: 0 });
    trace.record({ category: "tap-reenabled", dropped: 12 });
    expect(lines(path)).toEqual([
      { at: 1_000, category: "press-short" },
      { at: 1_000, category: "dropped", count: 12 },
      { at: 1_000, category: "tap-reenabled" },
    ]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("stays within two files", () => {
    dir = mkdtempSync(join(tmpdir(), "key-trace-"));
    const path = join(dir, "dictation-key.jsonl");
    const trace = fileKeyTrace(path, () => 1_764_000_000_000);
    for (let index = 0; index < 6_000; index++) {
      trace.record({ category: "press-spoiled", dropped: 0 });
    }
    expect(statSync(path).size).toBeLessThanOrEqual(KEY_TRACE_ROTATE_BYTES + 100);
    expect(statSync(`${path}.1`).size).toBeLessThanOrEqual(KEY_TRACE_ROTATE_BYTES + 100);
  });
});
