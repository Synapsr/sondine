import { describe, expect, it } from "vitest";
import { devFakeCodex } from "./dev-providers";

// « Codex (labo) » exists only in a development build that asks for it (ADR 063).

describe("the fake second provider", () => {
  const asked = { SONDINE_DEV_FAKE_PROVIDERS: "codex" };

  it("is ignored in a packaged build, whatever the environment says", () => {
    expect(devFakeCodex({ packaged: true, dev: false, env: asked })).toBe(false);
    expect(devFakeCodex({ packaged: true, dev: true, env: asked })).toBe(false);
  });

  it("is there in a development build that asks for it, and only then", () => {
    expect(devFakeCodex({ packaged: false, dev: true, env: asked })).toBe(true);
    expect(
      devFakeCodex({
        packaged: false,
        dev: true,
        env: { SONDINE_DEV_FAKE_PROVIDERS: "claude, codex" },
      }),
    ).toBe(true);
    expect(devFakeCodex({ packaged: false, dev: true, env: {} })).toBe(false);
    expect(
      devFakeCodex({
        packaged: false,
        dev: true,
        env: { SONDINE_DEV_FAKE_PROVIDERS: "codex-real" },
      }),
    ).toBe(false);
    expect(devFakeCodex({ packaged: false, dev: false, env: asked })).toBe(false);
  });
});
