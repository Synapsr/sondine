import { describe, expect, it } from "vitest";
import type { CoreConfigShape } from "../config";
import { aiProviders } from "./ai-providers";

// The providers core drives (ADR 063), as one list: Claude confined, a
// development build's fakes not. Nothing is started here.

const config = (options: { blocked?: "development" | null; fake?: string | null } = {}) =>
  ({
    updates: { blocked: options.blocked ?? null, testFeed: null },
    devFakeCodex: options.fake ?? null,
  }) as unknown as CoreConfigShape;

describe("the AI providers core drives", () => {
  it("is Claude alone, confined, in a packaged build", () => {
    const providers = aiProviders(config(), { sweep: () => undefined });
    expect(providers.map(({ id, name, lab, confined }) => ({ id, name, lab, confined }))).toEqual([
      { id: "claude", name: "Claude", lab: false, confined: true },
    ]);
  });

  it("adds a development build's « Codex (labo) », unconfined, after Claude", () => {
    const providers = aiProviders(config({ fake: "/repo/test/fake-claude" }), {
      sweep: () => undefined,
    });
    expect(providers.map(({ id, lab, confined }) => ({ id, lab, confined }))).toEqual([
      { id: "claude", lab: false, confined: true },
      { id: "codex", lab: true, confined: false },
    ]);
    expect(providers[1]?.name).toBe("Codex (labo)");
  });

  it("sweeps a crashed core's confined folders at the core's start, once per list made", () => {
    let swept = 0;
    aiProviders(config(), { sweep: () => (swept += 1) });
    expect(swept).toBe(1);
  });
});
