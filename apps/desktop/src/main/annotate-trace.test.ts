import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ANNOTATE_TRACE_ROTATE_BYTES, fileAnnotateTrace } from "./annotate-trace";

let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the annotations' local trace (ADR 065)", () => {
  it("appends one private JSON line per event, and rotates past its size", () => {
    dir = mkdtempSync(join(tmpdir(), "annotate-trace-"));
    const path = join(dir, "diagnostics", "annotate.jsonl");
    const trace = fileAnnotateTrace(path, () => 1_000);
    trace("capture-start", { detail: "key", ms: null });
    trace("finished", { ms: 12_000 });
    expect(readFileSync(path, "utf8")).toBe(
      '{"at":1000,"event":"capture-start","detail":"key","ms":null}\n{"at":1000,"event":"finished","ms":12000}\n',
    );
    expect(statSync(path).mode & 0o777).toBe(0o600);
    writeFileSync(path, "x".repeat(ANNOTATE_TRACE_ROTATE_BYTES + 1));
    trace("helper-exit", { code: 0, signal: null });
    expect(readFileSync(path, "utf8")).toBe(
      '{"at":1000,"event":"helper-exit","code":0,"signal":null}\n',
    );
    expect(statSync(`${path}.1`).size).toBe(ANNOTATE_TRACE_ROTATE_BYTES + 1);
  });
});
