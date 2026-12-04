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
  it("is Claude, then Codex for the journal alone, both confined, in a packaged build", () => {
    const providers = aiProviders(config(), { sweep: () => undefined });
    expect(
      providers.map(({ id, name, lab, confined, journalOnly }) => ({
        id,
        name,
        lab,
        confined,
        journalOnly,
      })),
    ).toEqual([
      { id: "claude", name: "Claude", lab: false, confined: true, journalOnly: false },
      { id: "codex", name: "Codex", lab: false, confined: true, journalOnly: true },
    ]);
  });

  it("puts a development build's « Codex (labo) », unconfined, in Codex's place", () => {
    const providers = aiProviders(config({ fake: "/repo/test/fake-claude" }), {
      sweep: () => undefined,
    });
    expect(
      providers.map(({ id, lab, confined, journalOnly }) => ({ id, lab, confined, journalOnly })),
    ).toEqual([
      { id: "claude", lab: false, confined: true, journalOnly: false },
      { id: "codex", lab: true, confined: false, journalOnly: false },
    ]);
    expect(providers[1]?.name).toBe("Codex (labo)");
  });

  it("sweeps a crashed core's confined folders at the core's start, once per list made", () => {
    let swept = 0;
    aiProviders(config(), { sweep: () => (swept += 1) });
    expect(swept).toBe(1);
  });
});
