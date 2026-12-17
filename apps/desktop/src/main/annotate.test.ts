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
    finished: async (input) => {
      calls.push(
        `finished ${input.annotation} ${input.startUs}-${input.endUs}${input.final ? " final" : ""}`,
      );
      await tick();
      calls.push(`taken ${input.annotation}`);
    },
    words: async (input) => {
      calls.push(`words ${input.episodeId} ${input.fromUs}-${input.toUs}`);
      return { segments: [{ t0: 0, t1: 500, text: "regardez ici" }], words: [], estimated: true };
    },
  };
  const traced: string[] = [];
  const annotate = createAnnotate({
    binary,
    folder: "/data/annotations",
    core,
    log: () => undefined,
    trace: (event, fields) => traced.push(`${event} ${JSON.stringify(fields ?? {})}`),
    spawn: () => {
      const helper = new FakeHelper();
      helpers.push(helper);
      return helper as unknown as ChildProcess;
    },
  });
  return { annotate, helpers, calls, traced };
}

describe("main's sondine-annotate (ADR 065)", () => {
  it("runs only while the setting is on and a call is recorded", () => {
    const { annotate, helpers } = setup();
    annotate.call(42);
    expect(helpers).toHaveLength(0);
    annotate.config({ enabled: true, excludedBundleIds: ["com.example.bank"], drawKey: "shift" });
    expect(helpers).toHaveLength(1);
    expect(helpers[0]?.lines).toEqual([
      {
        type: "config",
        folder: "/data/annotations",
        excludedBundleIds: ["com.example.bank"],
        shortcut: "Control+Alt+Mod+A",
        drawKey: "shift",
      },
      { type: "call", episodeId: 42 },
    ]);
  });

  it("starts nothing without a recorded call, nor without a binary", () => {
    const off = setup();
    off.annotate.config({ enabled: true, excludedBundleIds: [], drawKey: "shift" });
    expect(off.helpers).toHaveLength(0);
    const none = setup(null);
    none.annotate.config({ enabled: true, excludedBundleIds: [], drawKey: "shift" });
    none.annotate.call(42);
    expect(none.helpers).toHaveLength(0);
  });

  it("relays an annotation's start, words and finish between the helper and core", async () => {
    const { annotate, helpers, calls } = setup();
    annotate.config({ enabled: true, excludedBundleIds: [], drawKey: "shift" });
    annotate.call(42);
    const helper = helpers[0];
    helper?.say({ type: "ready", screen: "granted" });
    helper?.say({ type: "started", annotation: NAME, episodeId: 42, startUs: 1_000 });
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
      final: false,
    });
    await tick();
    expect(calls).toEqual([
      `started ${NAME} 42 1000`,
      "words 42 1000-9000",
      `finished ${NAME} 1000-9000`,
      `taken ${NAME}`,
    ]);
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
    annotate.config({ enabled: true, excludedBundleIds: [], drawKey: "shift" });
    annotate.call(42);
    const first = helpers[0];
    // No annotation in that call: the helper says no last revision comes, its input closes.
    annotate.call(null);
    expect(first?.lines.at(-1)).toEqual({ type: "call", episodeId: null });
    expect(first?.stdin.writableEnded).toBe(false);
    first?.say({ type: "last-revision", coming: false });
    await tick();
    expect(first?.stdin.writableEnded).toBe(true);
    // Its last annotation still lands.
    first?.say({
      type: "finished",
      annotation: NAME,
      episodeId: 42,
      startUs: 1,
      endUs: 2,
      final: true,
    });
    await tick();
    expect(calls).toEqual([`finished ${NAME} 1-2 final`, `taken ${NAME}`]);
    annotate.call(43);
    expect(helpers).toHaveLength(2);
    expect(helpers[1]?.lines.at(-1)).toEqual({ type: "call", episodeId: 43 });
    const stopped = annotate.stop();
    first?.exit();
    helpers[1]?.exit();
    await stopped;
  });

  it("keeps an annotating helper's input open for its last revision's words, then lets it go", async () => {
    const { annotate, helpers, calls } = setup();
    annotate.config({ enabled: true, excludedBundleIds: [], drawKey: "shift" });
    annotate.call(42);
    const helper = helpers[0];
    helper?.say({ type: "started", annotation: NAME, episodeId: 42, startUs: 1_000 });
    await tick();
    annotate.call(null);
    // A capture a stroke began, announced only as it ends: the last revision is coming.
    helper?.say({ type: "last-revision", coming: true });
    await tick();
    expect(helper?.stdin.writableEnded).toBe(false);
    // The last revision asks for its words after the call ended, and gets them.
    helper?.say({
      type: "words-request",
      request: 7,
      annotation: `${NAME}-r03`,
      episodeId: 42,
      fromUs: 1_000,
      toUs: 9_000,
    });
    await tick();
    expect(helper?.lines.at(-1)).toMatchObject({ type: "words", request: 7 });
    // The quit waits for the helper, then for core to take its last revision.
    const stopped = annotate.stop();
    helper?.say({
      type: "finished",
      annotation: `${NAME}-r03`,
      episodeId: 42,
      startUs: 1_000,
      endUs: 9_000,
      final: true,
    });
    await tick();
    expect(helper?.stdin.writableEnded).toBe(true);
    helper?.exit();
    await stopped;
    expect(calls.at(-1)).toBe(`taken ${NAME}-r03`);
  });

  it("bounds the quit, never kills a helper finishing late: its last revision stays for the next start", async () => {
    const { annotate, helpers } = setup();
    annotate.config({ enabled: true, excludedBundleIds: [], drawKey: "control" });
    annotate.call(42);
    const helper = helpers[0];
    helper?.say({ type: "last-revision", coming: true });
    let killed = false;
    helper?.on("exit", (_code, signal) => {
      if (signal === "SIGKILL") killed = true;
    });
    expect(await annotate.stopWithin(20)).toBe(false);
    expect(killed).toBe(false);
    // Within the bound it says all was taken.
    const { annotate: quick, helpers: quickHelpers } = setup();
    quick.config({ enabled: true, excludedBundleIds: [], drawKey: "control" });
    quick.call(42);
    const done = quick.stopWithin(1_000);
    quickHelpers[0]?.say({ type: "last-revision", coming: false });
    await tick();
    quickHelpers[0]?.exit();
    expect(await done).toBe(true);
    helper?.exit();
  });

  it("tells every helper running a call's annotation was forgotten", () => {
    const { annotate, helpers } = setup();
    annotate.config({ enabled: true, excludedBundleIds: [], drawKey: "control" });
    annotate.call(42);
    annotate.forget(1_234);
    expect(helpers[0]?.lines.at(-1)).toEqual({ type: "forget", startUs: 1_234 });
  });

  it("turning the setting off releases the helper; zone changes reach it", () => {
    const { annotate, helpers } = setup();
    annotate.config({ enabled: true, excludedBundleIds: [], drawKey: "shift" });
    annotate.call(42);
    annotate.config({ enabled: true, excludedBundleIds: ["org.example.Secret"], drawKey: "shift" });
    expect(helpers[0]?.lines.at(-1)).toEqual({
      type: "config",
      folder: "/data/annotations",
      excludedBundleIds: ["org.example.Secret"],
      shortcut: "Control+Alt+Mod+A",
      drawKey: "shift",
    });
    annotate.config({ enabled: false, excludedBundleIds: [], drawKey: "shift" });
    // Released: its input closes once it says no last revision comes.
    expect(helpers[0]?.lines.at(-1)).toEqual({ type: "call", episodeId: null });
  });

  it("hands a changed annotation key to the running helper, and null unbinds it", () => {
    const { annotate, helpers } = setup();
    annotate.shortcut("Control+Alt+Mod+N");
    annotate.config({ enabled: true, excludedBundleIds: [], drawKey: "shift" });
    annotate.call(42);
    const helper = helpers[0];
    expect(helper?.lines[0]).toMatchObject({ type: "config", shortcut: "Control+Alt+Mod+N" });
    annotate.shortcut("Shift+Mod+;");
    expect(helper?.lines.at(-1)).toEqual({
      type: "config",
      folder: "/data/annotations",
      excludedBundleIds: [],
      shortcut: "Shift+Mod+;",
      drawKey: "shift",
    });
    const sent = helper?.lines.length;
    annotate.shortcut("Shift+Mod+;");
    expect(helper?.lines.length).toBe(sent);
    annotate.shortcut(null);
    expect(helper?.lines.at(-1)).toMatchObject({ type: "config", shortcut: null });
  });

  it("passes the draw key and the call's microphone words, never another call's", () => {
    const { annotate, helpers } = setup();
    annotate.config({ enabled: true, excludedBundleIds: [], drawKey: "shift" });
    annotate.call(42);
    annotate.config({ enabled: true, excludedBundleIds: [], drawKey: "right-option" });
    expect(helpers[0]?.lines.at(-1)).toMatchObject({ type: "config", drawKey: "right-option" });
    const words = [
      { startUs: 1_000, endUs: 2_000, text: "regarde" },
      { startUs: 2_100, endUs: 2_500, text: "ici" },
    ];
    annotate.heard({ episodeId: 7, words });
    annotate.heard({ episodeId: 42, words: [] });
    annotate.heard({ episodeId: 42, words });
    expect(helpers[0]?.lines.at(-1)).toEqual({ type: "heard", words });
    expect(helpers[0]?.lines.filter((line) => line.type === "heard")).toHaveLength(1);
  });

  it("keeps a local trace of captures: events and durations, never a word", () => {
    const { annotate, helpers, traced } = setup();
    annotate.config({ enabled: true, excludedBundleIds: [], drawKey: "shift" });
    annotate.call(42);
    const helper = helpers[0];
    helper?.say({ type: "trace", event: "capture-start", detail: "phrase", ms: null });
    helper?.say({ type: "trace", event: "capture-end", detail: "quiet", ms: 14_000 });
    helper?.say({ type: "failed", reason: "screen", annotation: null });
    annotate.heard({ episodeId: 42, words: [{ startUs: 1, endUs: 2, text: "regarde" }] });
    expect(traced).toEqual([
      expect.stringMatching(/^helper-start /u),
      'capture-start {"detail":"phrase","ms":null}',
      'capture-end {"detail":"quiet","ms":14000}',
      'failed {"reason":"screen"}',
      'heard {"words":1}',
    ]);
    expect(traced.join("\n")).not.toContain("regarde");
  });
});
