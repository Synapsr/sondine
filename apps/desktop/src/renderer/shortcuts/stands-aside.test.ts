import { describe, expect, it, vi } from "vitest";
import { resolveAliases, resolveBindings } from "./registry";
import { standsAside } from "./shortcuts-provider";

// The provider reaches core through the window's bridge, which Node has not.
vi.mock("../core/orpc", () => ({ errorMessage: String, orpc: {} }));

describe("the player's keys standing aside", () => {
  const bindings = resolveBindings({}, "mac");
  const aliases = resolveAliases({}, "mac");
  const base = { pageActive: new Set<never>(), bindings, aliases, playerKeysTaken: 0 };

  it("give ← → to a keyframe opened large while it shows (ADR 065)", () => {
    const back = { ...base, scope: "player", binding: bindings["player.back"] };
    expect(standsAside(back)).toBe(false);
    expect(standsAside({ ...back, playerKeysTaken: 1 })).toBe(true);
  });

  it("never a page's own keys", () => {
    expect(
      standsAside({ ...base, scope: "episode", binding: "ArrowLeft", playerKeysTaken: 1 }),
    ).toBe(false);
  });
});
