import type { UpdatesStatus } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { m } from "../../paraglide/messages.js";
import { getLocale, overwriteGetLocale } from "../../paraglide/runtime.js";
import {
  asksForUpdates,
  readyCard,
  readyText,
  restartText,
  updateView,
  type ReadyRestart,
} from "./update-view";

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
  closedReady: null,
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

describe("the version's state in a few words (Téo, 2026-12-02)", () => {
  const found = { available: { version: "0.13.1", url: "https://example.org" } };

  it("says nothing before a check, up to date after one", () => {
    expect(updateView(status({})).short).toBeNull();
    expect(updateView(status({ checkedAtMs: 1 })).short).toBe("Up to date");
    expect(updateView(status({ checkedAtMs: 1, problem: "network" })).short).toBeNull();
  });

  it("names the version found and how far it is", () => {
    expect(updateView(status(found)).short).toBe("0.13.1 available");
    expect(updateView(status({ ...found, phase: "downloading", progress: 0.42 })).short).toBe(
      "0.13.1 · 42%",
    );
    const waiting = updateView(status({ ...found, phase: "ready", waitingFor: ["call"] }));
    expect(waiting.short).toBe("0.13.1 ready");
    expect(waiting.state).not.toBe(waiting.short);
  });
});

describe("the card of a ready version (Téo, 2026-12-04)", () => {
  const found = { available: { version: "0.20.1", url: "https://example.org" } };
  const ready = (change: Partial<UpdatesStatus> = {}) =>
    readyCard(status({ automatic: true, searches: true, ...found, phase: "ready", ...change }));

  it("is not there while nothing is ready", () => {
    expect(readyCard(undefined)).toBeNull();
    // No yes, nothing found: nothing in the window.
    expect(readyCard(status({ automatic: false }))).toBeNull();
    expect(readyCard(status({ automatic: true, searches: true }))).toBeNull();
    for (const phase of ["idle", "checking", "downloading", "verifying"] as const) {
      expect(readyCard(status({ automatic: true, ...found, phase }))).toBeNull();
    }
  });

  it("offers « Redémarrer » while it waits for an idle Mac", () => {
    expect(ready({ waitingFor: ["in-use"] })).toEqual({
      version: "0.20.1",
      restart: { kind: "restart" },
    });
    expect(ready()).toEqual({ version: "0.20.1", restart: { kind: "restart" } });
  });

  it("says what holds the install, before and after the click", () => {
    expect(ready({ waitingFor: ["call", "in-use"] })?.restart).toEqual({
      kind: "after",
      wait: "call",
    });
    expect(ready({ waitingFor: ["transcription"], requested: true })?.restart).toEqual({
      kind: "waiting",
      wait: "transcription",
    });
  });

  it("says Sondine restarts once asked with nothing in the way, and while it installs", () => {
    expect(ready({ requested: true })?.restart).toEqual({ kind: "restarting" });
    expect(ready({ phase: "installing" })?.restart).toEqual({ kind: "restarting" });
  });

  it("stays closed for its version, not for a later one", () => {
    expect(ready({ closedReady: "0.20.1" })).toBeNull();
    expect(ready({ closedReady: "0.20.0" })).not.toBeNull();
  });

  it("names the wait on its line, and keeps the button's words short", () => {
    expect(readyText({ kind: "restart" })).toBe(m.update_ready_when());
    expect(readyText({ kind: "after", wait: "call" })).toBe(
      m.update_ready_after_idle({ after: m.update_after_call() }),
    );
    expect(readyText({ kind: "waiting", wait: "call" })).toBe(
      m.update_ready_after({ after: m.update_after_call() }),
    );
    expect(readyText({ kind: "waiting", wait: "in-use" })).toBe(m.update_ready_when());
    expect(restartText({ kind: "restart" })).toBe(m.update_ready_restart());
    expect(restartText({ kind: "after", wait: "call" })).toBe(m.update_ready_restart());
    expect(restartText({ kind: "waiting", wait: "dictation" })).toBe(m.update_ready_restarting());
  });

  it("never puts more than a word on the button, in either language, whatever holds it", () => {
    const waits = [
      "call",
      "dictation",
      "conversation",
      "transcription",
      "sync",
      "task",
      "in-use",
    ] as const;
    const restarts: ReadyRestart[] = [
      { kind: "restart" },
      { kind: "restarting" },
      ...waits.flatMap((wait) => [
        { kind: "after", wait } as const,
        { kind: "waiting", wait } as const,
      ]),
    ];
    const base = getLocale;
    try {
      for (const locale of ["fr", "en"] as const) {
        overwriteGetLocale(() => locale);
        for (const restart of restarts) {
          // « Redémarrage… » is the longest: one word, on one line in the 15rem sidebar.
          const words = restartText(restart);
          expect(words.split(" ")).toHaveLength(1);
          expect(words.length).toBeLessThanOrEqual(m.update_ready_restarting().length);
        }
      }
    } finally {
      overwriteGetLocale(base);
    }
  });
});
