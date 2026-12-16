import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { createAnnotate, type AnnotateCore } from "./annotate";

class FakeHelper extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly pid = 5151;
  exitCode: number | null = null;
  signalCode: string | null = null;
  readonly lines: Record<string, unknown>[] = [];

  constructor() {
    super();
    this.stdin.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split("\n")) {
        if (line !== "") this.lines.push(JSON.parse(line));
      }
    });
  }

  say(event: object): void {
    this.stdout.write(`${JSON.stringify(event)}\n`);
  }

  exit(): void {
    this.exitCode = 0;
    this.emit("exit", 0, null);
  }

  kill(): boolean {
    this.signalCode = "SIGKILL";
    this.emit("exit", null, "SIGKILL");
    return true;
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const NAME = "call-42-2026-12-16T12-00-00/annotation-001";

function setup(binary: string | null = "/fake/sondine-annotate") {
  const helpers: FakeHelper[] = [];
  const calls: string[] = [];
  const core: AnnotateCore = {
    started: (input) =>
      calls.push(`started ${input.annotation} ${input.episodeId} ${input.startUs}`),
    finished: (input) => calls.push(`finished ${input.annotation} ${input.startUs}-${input.endUs}`),
    words: async (input) => {
      calls.push(`words ${input.episodeId} ${input.fromUs}-${input.toUs}`);
      return { segments: [{ t0: 0, t1: 500, text: "regardez ici" }], words: [], estimated: true };
    },
  };
  const states: string[] = [];
  const annotate = createAnnotate({
    binary,
    folder: "/data/annotations",
    core,
    log: () => undefined,
    onState: (event) => states.push(event.state),
    spawn: () => {
      const helper = new FakeHelper();
      helpers.push(helper);
      return helper as unknown as ChildProcess;
    },
  });
  return { annotate, helpers, calls, states };
}

describe("main's sondine-annotate (ADR 065)", () => {
  it("runs only while the setting is on and a call is recorded", () => {
    const { annotate, helpers } = setup();
    annotate.call(42);
    expect(helpers).toHaveLength(0);
    annotate.config({ enabled: true, excludedBundleIds: ["com.example.bank"] });
    expect(helpers).toHaveLength(1);
    expect(helpers[0]?.lines).toEqual([
      {
        type: "config",
        folder: "/data/annotations",
        excludedBundleIds: ["com.example.bank"],
        shortcut: "Control+Alt+Mod+A",
      },
      { type: "call", episodeId: 42 },
    ]);
  });

  it("starts nothing without a recorded call, nor without a binary", () => {
    const off = setup();
    off.annotate.config({ enabled: true, excludedBundleIds: [] });
    expect(off.helpers).toHaveLength(0);
    const none = setup(null);
    none.annotate.config({ enabled: true, excludedBundleIds: [] });
    none.annotate.call(42);
    expect(none.helpers).toHaveLength(0);
  });

  it("relays an annotation's start, words and finish between the helper and core", async () => {
    const { annotate, helpers, calls, states } = setup();
    annotate.config({ enabled: true, excludedBundleIds: [] });
    annotate.call(42);
    const helper = helpers[0];
    helper?.say({ type: "ready", screen: "granted" });
    helper?.say({ type: "started", annotation: NAME, episodeId: 42, startUs: 1_000 });
    helper?.say({ type: "state", state: "filming", pen: false });
    helper?.say({
      type: "words-request",
      request: 1,
      annotation: NAME,
      episodeId: 42,
      fromUs: 1_000,
      toUs: 9_000,
    });
    await tick();
    helper?.say({
      type: "finished",
      annotation: NAME,
      episodeId: 42,
      startUs: 1_000,
      endUs: 9_000,
    });
    await tick();
    expect(calls).toEqual([
      `started ${NAME} 42 1000`,
      "words 42 1000-9000",
      `finished ${NAME} 1000-9000`,
    ]);
    expect(states).toEqual(["filming"]);
    expect(helper?.lines.at(-1)).toEqual({
      type: "words",
      request: 1,
      transcript: {
        segments: [{ t0: 0, t1: 500, text: "regardez ici" }],
        words: [],
        estimated: true,
      },
    });
  });

  it("lets the helper of an ended call finish, and starts a new one for the next call", async () => {
    const { annotate, helpers, calls } = setup();
    annotate.config({ enabled: true, excludedBundleIds: [] });
    annotate.call(42);
    const first = helpers[0];
    annotate.call(null);
    expect(first?.lines.at(-1)).toEqual({ type: "call", episodeId: null });
    expect(first?.stdin.writableEnded).toBe(true);
    // Its last annotation still lands.
    first?.say({ type: "finished", annotation: NAME, episodeId: 42, startUs: 1, endUs: 2 });
    await tick();
    expect(calls).toEqual([`finished ${NAME} 1-2`]);
    annotate.call(43);
    expect(helpers).toHaveLength(2);
    expect(helpers[1]?.lines.at(-1)).toEqual({ type: "call", episodeId: 43 });
    const stopped = annotate.stop();
    first?.exit();
    helpers[1]?.exit();
    await stopped;
  });

  it("turning the setting off releases the helper; zone changes reach it", () => {
    const { annotate, helpers } = setup();
    annotate.config({ enabled: true, excludedBundleIds: [] });
    annotate.call(42);
    annotate.config({ enabled: true, excludedBundleIds: ["org.example.Secret"] });
    expect(helpers[0]?.lines.at(-1)).toEqual({
      type: "config",
      folder: "/data/annotations",
      excludedBundleIds: ["org.example.Secret"],
      shortcut: "Control+Alt+Mod+A",
    });
    annotate.config({ enabled: false, excludedBundleIds: [] });
    expect(helpers[0]?.stdin.writableEnded).toBe(true);
  });

  it("hands a changed annotation key to the running helper, and null unbinds it", () => {
    const { annotate, helpers } = setup();
    annotate.shortcut("Control+Alt+Mod+N");
    annotate.config({ enabled: true, excludedBundleIds: [] });
    annotate.call(42);
    const helper = helpers[0];
    expect(helper?.lines[0]).toMatchObject({ type: "config", shortcut: "Control+Alt+Mod+N" });
    annotate.shortcut("Shift+Mod+;");
    expect(helper?.lines.at(-1)).toEqual({
      type: "config",
      folder: "/data/annotations",
      excludedBundleIds: [],
      shortcut: "Shift+Mod+;",
    });
    const sent = helper?.lines.length;
    annotate.shortcut("Shift+Mod+;");
    expect(helper?.lines.length).toBe(sent);
    annotate.shortcut(null);
    expect(helper?.lines.at(-1)).toMatchObject({ type: "config", shortcut: null });
  });

  it("passes the island's pen and ✕", () => {
    const { annotate, helpers } = setup();
    annotate.config({ enabled: true, excludedBundleIds: [] });
    annotate.call(42);
    annotate.pen(true);
    annotate.discard();
    expect(helpers[0]?.lines.slice(-2)).toEqual([{ type: "pen", on: true }, { type: "discard" }]);
  });
});
