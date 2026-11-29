import type { UpdatesStatus } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { asksForUpdates } from "./update-view";

const status = (change: Partial<UpdatesStatus>): UpdatesStatus => ({
  automatic: null,
  searches: false,
  blocked: null,
  current: "0.12.0",
  available: null,
  phase: "idle",
  progress: null,
  waitingFor: [],
  requested: false,
  checkedAtMs: null,
  problem: null,
  updated: null,
  ...change,
});

describe("the updates question (ADR 045)", () => {
  it("is asked once, where a yes would do something", () => {
    expect(asksForUpdates(undefined)).toBe(false);
    expect(asksForUpdates(status({}))).toBe(true);
    expect(asksForUpdates(status({ automatic: false }))).toBe(false);
    expect(asksForUpdates(status({ blocked: "development" }))).toBe(false);
  });

  it("is asked again, answered or not, in the first run seen again", () => {
    expect(asksForUpdates(status({ automatic: true }), true)).toBe(true);
    expect(asksForUpdates(status({ automatic: false }), true)).toBe(true);
    expect(asksForUpdates(status({ blocked: "development" }), true)).toBe(false);
  });
});
