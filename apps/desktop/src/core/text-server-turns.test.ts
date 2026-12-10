import {
  CLEANUP_CAPABILITIES,
  CLEANUP_MANIFEST,
  CLEANUP_RESOURCES,
  type EngineState,
  type TextEngine,
} from "@sondine/engines";
import { describe, expect, it } from "vitest";
import { textServerTurns } from "./text-server-turns";

// The journal's server and the cleanup's take turns (ADR 064): never both,
// a dictation never stops the journal at work, the journal never fails for
// a cleanup server.

function engine(initial: EngineState = "absent") {
  let state = initial;
  const fake: TextEngine & { set(next: EngineState): void; unloads: number } = {
    manifest: CLEANUP_MANIFEST,
    capabilities: CLEANUP_CAPABILITIES,
    resources: CLEANUP_RESOURCES,
    state: () => state,
    pid: () => undefined,
    load: async () => ({ loadMs: 0 }),
    unload: async () => {
      fake.unloads += 1;
      state = "absent";
    },
    generate: async () => {
      throw new Error("not here");
    },
    set: (next) => {
      state = next;
    },
    unloads: 0,
  };
  return fake;
}

describe("text server turns", () => {
  it("lets a cleanup take an idle journal model, never one at work or starting", async () => {
    let clock = 0;
    const turns = textServerTurns(
      () => clock,
      async () => undefined,
    );
    const journal = engine("ready");
    turns.registerJournal(() => journal);
    await turns.beforeCleanup();
    expect(journal.unloads).toBe(1);
    journal.set("busy");
    await expect(turns.beforeCleanup()).rejects.toMatchObject({ code: "worker_running" });
    // The journal claimed its start, its server not up yet: refused too.
    journal.set("absent");
    await turns.beforeJournal();
    await expect(turns.beforeCleanup()).rejects.toMatchObject({ code: "worker_running" });
    clock += 20_000;
    await expect(turns.beforeCleanup()).resolves.toBeUndefined();
  });

  it("has the journal wait for a cleanup server still starting, then let it go", async () => {
    let clock = 0;
    const cleanup = engine();
    let polls = 0;
    const turns = textServerTurns(
      () => clock,
      async () => {
        polls += 1;
        // The cleanup's server comes up while the journal waits.
        if (polls === 2) cleanup.set("ready");
        clock += 100;
      },
    );
    turns.registerCleanup(() => cleanup);
    await turns.beforeCleanup();
    await turns.beforeJournal();
    expect(polls).toBe(2);
    expect(cleanup.unloads).toBe(1);
    expect(cleanup.state()).toBe("absent");
  });
});
