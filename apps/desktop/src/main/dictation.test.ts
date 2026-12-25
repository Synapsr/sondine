import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { createDictation, type DictationCore } from "./dictation";

const ID = "6f1d6c1e-2f6b-4d61-9d0e-5c3a0f2b1a10";

class FakeHelper extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = 4343;
  readonly lines: Record<string, unknown>[] = [];

  constructor() {
    super();
    this.stdin.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split("\n")) {
        if (line !== "") this.lines.push(JSON.parse(line));
      }
    });
    this.stdin.on("finish", () => this.emit("exit", 0, null));
  }

  say(event: object): void {
    this.stdout.write(`${JSON.stringify(event)}\n`);
  }

  kill(): boolean {
    this.emit("exit", null, "SIGKILL");
    return true;
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

function setup() {
  const helpers: FakeHelper[] = [];
  const calls: string[] = [];
  const core: DictationCore = {
    start: (id, app) => calls.push(app === null ? `start ${id}` : `start ${id} in ${app}`),
    stop: (id, spoiled) => calls.push(spoiled ? `stop ${id} spoiled` : `stop ${id}`),
    cancel: (id, reason) => calls.push(`cancel ${id} ${reason}`),
    delivered: (id, outcome, app) => calls.push(`delivered ${id} ${outcome} ${app}`),
    native: (native) => calls.push(`native ${native === null ? "gone" : native.shortcuts.join()}`),
    pasteLast: () => calls.push("paste-last"),
    keyTrace: (input) => calls.push(`key ${input.category} ${input.dropped}`),
  };
  const pids: (number | null)[] = [];
  const dictation = createDictation({
    binary: "/fake/sondine-dictation",
    core,
    labels: () => ({
      copied: "Copié",
      secureInput: "Champ protégé",
      error: "Erreur",
      nothingHeard: "Rien entendu",
      noMicrophone: "Aucun micro",
      noModel: "Modèle à installer",
      limit: "10 min max",
      kept: "Gardée dans Dictées",
      cleaning: "Nettoyage",
      raw: "Brut",
    }),
    onPid: (pid) => pids.push(pid),
    log: () => undefined,
    spawn: () => {
      const helper = new FakeHelper();
      helpers.push(helper);
      return helper as unknown as ChildProcess;
    },
  });
  return { dictation, helpers, calls, pids };
}

const config = {
  kind: "config" as const,
  enabled: true,
  shortcuts: [
    {
      kind: "chord" as const,
      keyCode: 49,
      modifiers: ["control" as const, "option" as const],
    },
    { kind: "key" as const, key: "fn" as const },
  ],
  mode: "hold-or-double-tap" as const,
  sounds: true,
  escapeHoldMs: 1000,
  pasteLast: {
    kind: "chord" as const,
    keyCode: 9,
    modifiers: ["control" as const, "option" as const],
  },
};

describe("createDictation", () => {
  it("runs the helper while on, configures it once ready, and relays its gestures to core", async () => {
    const { dictation, helpers, calls, pids } = setup();
    dictation.apply(config);
    const helper = helpers[0];
    if (helper === undefined) throw new Error("started");
    expect(pids).toEqual([4343]);
    helper.say({ type: "ready", notch: true });
    await tick();
    expect(helper.lines[0]).toMatchObject({
      type: "config",
      shortcuts: [
        { kind: "chord", keyCode: 49, modifiers: ["control", "option"] },
        { kind: "key", key: "fn" },
      ],
      mode: "hold-or-double-tap",
      pasteLast: { kind: "chord", keyCode: 9, modifiers: ["control", "option"] },
      escapeHoldMs: 1000,
      labels: { copied: "Copié" },
    });
    expect(helper.lines[1]).toEqual({ type: "permissions.check" });
    helper.say({ type: "shortcut", statuses: ["ok", "needs-permission"], pasteLast: "ok" });
    helper.say({ type: "start", id: ID, app: "com.apple.Notes" });
    helper.say({ type: "stop", id: ID, spoiled: false });
    helper.say({ type: "delivered", id: ID, outcome: "not-allowed", app: "com.apple.Notes" });
    helper.say({ type: "paste-last" });
    // Its stderr: the categories only, never other text.
    helper.stderr.write("sondine-dictation: press-short\nun mot dicté\n");
    await tick();
    expect(calls).toEqual([
      "native ok,needs-permission",
      `start ${ID} in com.apple.Notes`,
      `stop ${ID}`,
      `delivered ${ID} copied com.apple.Notes`,
      "paste-last",
      "key press-short 0",
    ]);
  });

  it("gives core's indicator, flash and text to the helper, with main's words", async () => {
    const { dictation, helpers } = setup();
    dictation.apply(config);
    const helper = helpers[0];
    if (helper === undefined) throw new Error("started");
    dictation.apply({
      kind: "indicator",
      id: ID,
      phase: "recording",
      level: 0.4,
      text: "Bonjour",
    });
    dictation.apply({ kind: "indicator", id: ID, phase: "transcribing" });
    dictation.apply({ kind: "flash", id: ID, flash: "nothing-heard" });
    dictation.apply({ kind: "flash", id: ID, flash: "kept" });
    dictation.apply({ kind: "deliver", id: ID, text: "Bonjour.", output: "paste" });
    await tick();
    expect(helper.lines).toEqual([
      {
        type: "indicator",
        id: ID,
        phase: "recording",
        level: 0.4,
        text: "Bonjour",
      },
      {
        type: "indicator",
        id: ID,
        phase: "transcribing",
        level: null,
        text: null,
      },
      { type: "flash", id: ID, label: "Rien entendu", tone: "info" },
      { type: "flash", id: ID, label: "Gardée dans Dictées", tone: "info" },
      { type: "deliver", id: ID, text: "Bonjour.", output: "paste" },
    ]);
  });

  it("tells core why its helper cancelled, and a stop another key came with", async () => {
    const { dictation, helpers, calls } = setup();
    dictation.apply(config);
    const helper = helpers[0];
    if (helper === undefined) throw new Error("started");
    helper.say({ type: "start", id: ID, app: null });
    helper.say({ type: "cancel", id: ID, reason: "escape" });
    helper.say({ type: "start", id: ID, app: null });
    helper.say({ type: "stop", id: ID, spoiled: true });
    await tick();
    expect(calls).toContain(`cancel ${ID} escape`);
    expect(calls).toContain(`stop ${ID} spoiled`);
    dictation.apply({ ...config, enabled: false });
  });

  it("stops the helper when turned off, and says so to core", async () => {
    const { dictation, helpers, calls, pids } = setup();
    dictation.apply(config);
    dictation.apply({ ...config, enabled: false });
    await tick();
    expect(helpers).toHaveLength(1);
    expect(pids.at(-1)).toBeNull();
    expect(calls.at(-1)).toBe("native gone");
    expect(dictation.on()).toBe(false);
  });

  it("cancels the dictation its helper was recording when the helper dies, before starting another", async () => {
    const { dictation, helpers, calls } = setup();
    dictation.apply(config);
    const helper = helpers[0];
    if (helper === undefined) throw new Error("started");
    helper.say({ type: "start", id: ID, app: null });
    await tick();
    helper.kill();
    await tick();
    // Nobody can stop it any more: ⎋ and the release went with the helper.
    expect(calls).toContain(`cancel ${ID} helper-gone`);
    dictation.apply({ ...config, enabled: false });
  });

  it("does not start the helper again once turned off while a restart waited", async () => {
    const { dictation, helpers } = setup();
    dictation.apply(config);
    helpers[0]?.kill();
    dictation.apply({ ...config, enabled: false });
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(helpers).toHaveLength(1);
  });

  it("refuses a delivery without a helper", () => {
    const { dictation, calls } = setup();
    dictation.apply({ kind: "deliver", id: ID, text: "x", output: "copy" });
    expect(calls).toEqual([`delivered ${ID} refused null`]);
  });
});
