import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLiveDiarizer, type LiveDiarizer, type LiveDiarizerDeadlines } from "./worker.ts";

const fake = fileURLToPath(new URL("../../test/fake-live-worker.ts", import.meta.url));

let dir: string;
let crashes: string[];
let diarizer: LiveDiarizer | null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sondine-live-"));
  writeFileSync(join(dir, "model.gguf"), "x");
  crashes = [];
  diarizer = null;
});
afterEach(async () => {
  await diarizer?.stop();
  rmSync(dir, { recursive: true, force: true });
});

function live(scenario = "normal", deadlines: Partial<LiveDiarizerDeadlines> = {}): LiveDiarizer {
  diarizer = createLiveDiarizer({
    liveBinary: process.execPath,
    executableArgs: [fake, "--scenario", scenario, "--log", join(dir, "log")],
    artifact: {
      artifactId: "diarizer",
      version: "1",
      dir,
      path: join(dir, "model.gguf"),
      sha256: "0",
      sizeBytes: 1,
      licenseId: "x",
    },
    deadlines,
    onCrash: (how) => crashes.push(how),
  });
  return diarizer;
}
const log = () =>
  readFileSync(join(dir, "log"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
/** `seconds` of voice `n` (0 is silence). */
const said = (n: number, seconds: number) => new Int16Array(seconds * 16_000).fill(n * 1000);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("the live diarizer", () => {
  it("gives each voice's segments as they settle, one piece at a time, in order", async () => {
    const live1 = live();
    const [first, second, third] = await Promise.all([
      live1.push("a", said(1, 2)),
      live1.push("a", said(2, 2)),
      live1.push("a", said(0, 2)),
    ]);
    expect(first).toEqual({ settled: 1, segments: [], speaking: [{ start: 0, voice: 0 }] });
    expect(second).toEqual({
      settled: 3,
      segments: [{ start: 0, end: 2, voice: 0 }],
      speaking: [{ start: 2, voice: 1 }],
    });
    expect(third?.segments).toEqual([{ start: 2, end: 4, voice: 1 }]);
    expect(log().filter((entry) => entry["event"] === "start")).toHaveLength(1);
  });

  it("keeps streams apart, and starts one afresh once forgotten", async () => {
    const live1 = live();
    await live1.push("a", said(1, 2));
    await live1.push("b", said(2, 2));
    live1.forget("a");
    expect((await live1.push("a", said(2, 2))).speaking).toEqual([{ start: 0, voice: 1 }]);
    expect(
      log()
        .filter((entry) => entry["event"] === "piece")
        .map((entry) => [entry["id"], entry["seq"]]),
    ).toEqual([
      ["a", 0],
      ["b", 0],
      ["a", 0],
    ]);
  });

  it("is gone when `stop` resolves, and starts again when needed", async () => {
    const live1 = live();
    await live1.push("a", said(1, 1));
    const pid = live1.pid();
    expect(pid).toBeDefined();
    await live1.stop();
    expect(live1.pid()).toBeUndefined();
    expect(alive(pid ?? 0)).toBe(false);
    expect(crashes).toEqual([]);
    await live1.push("a", said(1, 1));
    expect(live1.pid()).not.toBe(pid);
  });

  it("refuses what waits when stopped, a start under way included", async () => {
    const live1 = live("silent");
    const pushed = live1.push("a", said(1, 1));
    const refused = expect(pushed).rejects.toMatchObject({ code: "cancelled" });
    await live1.stop();
    await refused;
    expect(live1.pid()).toBeUndefined();
  });

  it("kills a worker that hangs, tells of one that dies, and can start another", async () => {
    const hung = live("hang", { pushMs: 100 });
    await expect(hung.push("a", said(1, 1))).rejects.toMatchObject({ code: "deadline" });
    expect(hung.pid()).toBeUndefined();
    await hung.stop();
    crashes = [];
    const dying = live("crash");
    await dying.push("a", said(1, 1));
    await expect(dying.push("a", said(1, 1))).rejects.toMatchObject({ code: "crashed" });
    expect(crashes).toEqual(["exit 7"]);
    await expect(dying.push("a", said(1, 1))).resolves.toMatchObject({ settled: 0 });
  });

  it("refuses another release's worker, one that never gets ready, and missing weights", async () => {
    await expect(live("wrong-version").push("a", said(1, 1))).rejects.toMatchObject({
      code: "protocol",
    });
    await diarizer?.stop();
    await expect(live("silent", { readyMs: 200 }).push("a", said(1, 1))).rejects.toMatchObject({
      code: "deadline",
    });
    rmSync(join(dir, "model.gguf"));
    await expect(live().push("a", said(1, 1))).rejects.toMatchObject({ code: "load_failed" });
  });
});
