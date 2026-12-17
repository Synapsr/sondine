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
// a cleanup server, and starts never cross.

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

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("text server turns", () => {
  it("lets a cleanup take an idle journal model, never one at work", async () => {
    const turns = textServerTurns(Date.now, tick);
    const journal = engine("ready");
    const cleanup = engine();
    turns.registerJournal(() => journal);
    turns.registerCleanup(() => cleanup);
    await turns.beforeCleanup();
    expect(journal.unloads).toBe(1);
    cleanup.set("ready");
    journal.set("busy");
    await expect(turns.beforeCleanup()).rejects.toMatchObject({ code: "worker_running" });
  });

  it("starts one server at a time: the second waits until the first is up, then sees it", async () => {
    const turns = textServerTurns(Date.now, tick);
    const journal = engine();
    const cleanup = engine();
    turns.registerJournal(() => journal);
    turns.registerCleanup(() => cleanup);
    // The cleanup's start begins; the journal's comes before its server is up.
    await turns.beforeCleanup();
    let journalGoes = false;
    const second = turns.beforeJournal().then(() => {
      journalGoes = true;
    });
    await tick();
    await tick();
    expect(journalGoes).toBe(false);
    // The cleanup's server comes up: the journal lets it go, then starts.
    cleanup.set("ready");
    await second;
    expect(cleanup.unloads).toBe(1);
    // A cleanup asked while the journal starts is refused once it is up.
    const third = turns.beforeCleanup();
    journal.set("loading");
    await expect(third).rejects.toMatchObject({ code: "worker_running" });
  });
});
