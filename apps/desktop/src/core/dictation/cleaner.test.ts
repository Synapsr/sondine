import {
  CLEANUP_CAPABILITIES,
  CLEANUP_MANIFEST,
  CLEANUP_RESOURCES,
  type EngineState,
  type TextEngine,
  type TextRequest,
} from "@sondine/engines";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLEANUP_MAX_CHARS, DictationCleaner, MAC_TOO_SLOW_AFTER } from "./cleaner";

// The cleaner's own rules (ADR 064): what it loads at the press and lets go
// after 5 minutes, what it starts for Claude and ends unused, and what it
// never sends.

function fake(answer = "On se voit mercredi.") {
  let state: EngineState = "absent";
  const asked: TextRequest[] = [];
  const prepared: Pick<TextRequest, "system" | "schema">[] = [];
  const calls: string[] = [];
  const engine: TextEngine = {
    manifest: CLEANUP_MANIFEST,
    capabilities: CLEANUP_CAPABILITIES,
    resources: CLEANUP_RESOURCES,
    state: () => state,
    pid: () => (state === "absent" ? undefined : 42),
    load: async () => {
      calls.push("load");
      state = "ready";
      return { loadMs: 0 };
    },
    unload: async () => {
      calls.push("unload");
      state = "absent";
    },
    generate: async (request) => {
      asked.push(request);
      state = "ready";
      return {
        requestId: request.id,
        text: JSON.stringify({ text: answer }),
        stop: "complete",
        provenance: {
          engineId: "fake",
          engineVersion: "1",
          runtime: "test",
          adapterClass: "product",
          modelSha256: "0",
          config: {},
        },
        metrics: { promptTokens: 0, outputTokens: 4, promptMs: 0, generateMs: 0, computeMs: 0 },
      };
    },
    prepare: (shape) => {
      prepared.push(shape);
      calls.push("prepare");
    },
    release: () => {
      calls.push("release");
    },
  };
  return { engine, asked, prepared, calls };
}

afterEach(() => vi.useRealTimers());

describe("DictationCleaner", () => {
  it("loads the Mac's model at the press and lets it go 5 minutes after the last dictation", async () => {
    vi.useFakeTimers();
    const mac = fake();
    const events: string[] = [];
    const cleaner = new DictationCleaner({
      mac: () => mac.engine,
      claude: () => null,
      terms: () => [],
      log: (event) => events.push(event),
    });
    cleaner.prepare({ level: "light", with: "mac" }, "a");
    await vi.advanceTimersByTimeAsync(0);
    expect(mac.calls).toEqual(["load"]);
    // The instructions read once while the user speaks: one token, nothing said in it.
    expect(mac.asked[0]).toMatchObject({ id: "cleanup-warm", maxOutputTokens: 1 });
    expect(JSON.parse(mac.asked[0]?.user ?? "")).toEqual({ dictation: "" });
    await cleaner.clean({ level: "light", with: "mac" }, "Euh, on se voit mardi, non, mercredi.");
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(mac.calls).not.toContain("unload");
    await vi.advanceTimersByTimeAsync(60_000 + 1);
    expect(mac.calls).toContain("unload");
    expect(events).toContain("dictation.cleanup-unloaded");
  });

  it("says this Mac is too slow after its deadlines in a row, and not after one answer in time", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const mac = fake();
    const claude = fake();
    // Each answer takes `wait` ms: past the deadline (1 s + 30 ms a word) or well within it.
    let wait = 5_000;
    for (const one of [mac, claude]) {
      const generate = one.engine.generate;
      one.engine.generate = async (request, options) => {
        await new Promise((resolve) => setTimeout(resolve, wait));
        return generate(request, options);
      };
    }
    const cleaner = new DictationCleaner({
      mac: () => mac.engine,
      claude: () => claude.engine,
      terms: () => [],
    });
    const light = { level: "light", with: "mac" } as const;
    const said = "Euh, on se voit mardi, non, mercredi.";
    const clean = async (choice: Parameters<typeof cleaner.clean>[0], text = said) => {
      const done = cleaner.clean(choice, text);
      await vi.advanceTimersByTimeAsync(wait + 1);
      return done;
    };
    for (let late = 1; late < MAC_TOO_SLOW_AFTER; late += 1) {
      expect((await clean(light)).outcome).toBe("deadline");
      expect(cleaner.macTooSlow()).toBe(false);
    }
    expect((await clean(light)).outcome).toBe("deadline");
    expect(cleaner.macTooSlow()).toBe(true);
    // Nothing to clean asks no model: it says nothing of its speed.
    expect((await clean(light, "Le devis est parti ce matin.")).outcome).toBe("skipped");
    expect(cleaner.macTooSlow()).toBe(true);
    // Claude's deadlines and answers are not this Mac's.
    wait = 200;
    expect((await clean({ level: "light", with: "claude" })).outcome).toBe("done");
    expect(cleaner.macTooSlow()).toBe(true);
    // One answer within its deadline clears it.
    expect((await clean(light)).outcome).toBe("done");
    expect(cleaner.macTooSlow()).toBe(false);
    wait = 5_000;
    expect((await clean({ level: "light", with: "claude" })).outcome).toBe("deadline");
    expect((await clean({ level: "light", with: "claude" })).outcome).toBe("deadline");
    expect((await clean({ level: "light", with: "claude" })).outcome).toBe("deadline");
    expect(cleaner.macTooSlow()).toBe(false);
  });

  it("starts Claude's CLI at the press with the instructions alone, and ends it unused", async () => {
    const claude = fake();
    const cleaner = new DictationCleaner({
      mac: () => null,
      claude: () => claude.engine,
      terms: () => ["Maëlle Kervella"],
    });
    cleaner.prepare({ level: "rewrite", with: "claude" }, "a");
    expect(claude.prepared).toHaveLength(1);
    expect(claude.prepared[0]?.system).toContain("Maëlle Kervella");
    expect(claude.prepared[0]?.system).toContain("Rewrite");
    // Another dictation's release leaves it; its own ends it.
    cleaner.release("b");
    expect(claude.calls).toEqual(["prepare"]);
    cleaner.release("a");
    expect(claude.calls).toEqual(["prepare", "release"]);
  });

  it("sends nothing to Claude from a private zone's hold or an end the helper did not tell, nor what is too long or has nothing to clean", async () => {
    const claude = fake();
    const cleaner = new DictationCleaner({
      mac: () => null,
      claude: () => claude.engine,
      terms: () => [],
    });
    const light = { level: "light", with: "claude" } as const;
    expect((await cleaner.clean(light, "Euh, on décale à jeudi.", { local: true })).outcome).toBe(
      "unavailable",
    );
    const long = `Euh, ${"on décale encore à jeudi. ".repeat(60)}`;
    expect(long.length).toBeGreaterThan(CLEANUP_MAX_CHARS);
    expect((await cleaner.clean(light, long)).outcome).toBe("skipped");
    expect((await cleaner.clean(light, "Merci, à demain.")).outcome).toBe("skipped");
    expect(claude.asked).toHaveLength(0);
  });
});
