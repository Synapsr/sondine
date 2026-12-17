import { describe, expect, it } from "vitest";
import { screenRefused } from "./annotation";

describe("Screen Recording missing, in Settings (ADR 065)", () => {
  it("says so while on and withdrawn, or when turning on was refused", () => {
    expect(screenRefused({ enabled: true, screen: "refused" }, false)).toBe(true);
    expect(screenRefused({ enabled: false, screen: "refused" }, true)).toBe(true);
    expect(screenRefused({ enabled: false, screen: "refused" }, false)).toBe(false);
    expect(screenRefused({ enabled: true, screen: "granted" }, false)).toBe(false);
    expect(screenRefused(undefined, true)).toBe(false);
  });
});
