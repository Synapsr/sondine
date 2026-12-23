import { describe, expect, it } from "vitest";
import { explains, isFailure } from "./tool-failure";

describe("a refused read", () => {
  it("is no failure when refused for its size: the agent reads a shorter window", () => {
    const tooLong = { state: "failed", failure: "too-long" } as const;
    expect(isFailure(tooLong)).toBe(false);
    expect(explains(tooLong)).toBe(true);
  });

  it("is a failure for the other causes, the limit's refusal aside", () => {
    expect(isFailure({ state: "failed", failure: "invalid" })).toBe(true);
    expect(isFailure({ state: "failed", failure: "error" })).toBe(true);
    expect(isFailure({ state: "failed", failure: null })).toBe(true);
    expect(isFailure({ state: "failed", failure: "outside-limit" })).toBe(false);
    expect(explains({ state: "failed", failure: "outside-limit" })).toBe(false);
    expect(isFailure({ state: "done", failure: null })).toBe(false);
  });
});
