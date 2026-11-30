import type { UpdatesStatus } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { asksForUpdates, updateView } from "./update-view";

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

describe("« Mettre à jour et redémarrer » (ADR 045 amended)", () => {
  const found = { available: { version: "0.13.1", url: "https://example.org" } };

  it("shows once a version is found, whatever the switch, until it is asked for", () => {
    expect(updateView(status({})).updatable).toBe(false);
    expect(updateView(status({ ...found, automatic: false })).updatable).toBe(true);
    expect(updateView(status({ ...found, phase: "ready" })).updatable).toBe(true);
    expect(updateView(status({ ...found, requested: true })).updatable).toBe(false);
    expect(updateView(status({ ...found, phase: "downloading", progress: 0.5 })).updatable).toBe(
      false,
    );
  });

  it("gives way to why this app cannot replace itself", () => {
    const view = updateView(status({ ...found, automatic: false, blocked: "move" }));
    expect(view.updatable).toBe(false);
    expect(view.blocked).not.toBeNull();
    expect(updateView(status({ automatic: false, blocked: "move" })).blocked).toBeNull();
  });
});
