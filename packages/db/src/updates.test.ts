import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordCallActive, recordListenActive, recordSpanEnded, touchSpans } from "./calls";
import { setDictationApp } from "./dictation-apps";
import { t0, tempDatabase, type TempDatabase } from "./test-helpers";
import { captureGoingOn, DICTATION_WINDOW_MS, SPAN_VOUCHED_MS } from "./updates";

let temp: TempDatabase;
beforeEach(() => {
  temp = tempDatabase();
});
afterEach(() => temp.cleanup());

const MIN = 60_000;
/** A clock `ms` into a boot that started at `t0`. */
const at = (ms: number) => ({ wallMs: t0 + ms, continuousUs: ms * 1000 });

function listen(uid: string, bundleId: string, fromMs = 0) {
  recordListenActive(temp.db, {
    uid,
    sessionId: "s",
    bundleId,
    via: "app",
    at: at(fromMs),
    nowMs: t0 + fromMs,
  });
}

/** The helper's clock vouches for the open spans up to `ms`, every 10 s. */
function vouch(uids: string[], toMs: number) {
  for (let ms = 10_000; ms <= toMs; ms += 10_000) {
    touchSpans(temp.db, "listens", { uids, at: at(ms) });
    touchSpans(temp.db, "calls", { uids, at: at(ms) });
  }
}

const goingOn = (ms: number) => captureGoingOn(temp.db, t0 + ms);

describe("what capture is in the middle of, for an update", () => {
  it("waits for a dictation app in its first ten minutes, then no longer", () => {
    listen("hex", "anomaly.hex");
    vouch(["hex"], 9 * MIN);
    expect(goingOn(9 * MIN).dictation).toBe(true);
    // Hex keeping the microphone open is no dictation past grouping's window.
    vouch(["hex"], 4 * 60 * MIN);
    expect(goingOn(DICTATION_WINDOW_MS + 1).dictation).toBe(false);
    expect(goingOn(4 * 60 * MIN).dictation).toBe(false);
  });

  it("never waits for an app that is no dictation app, however long it listens", () => {
    listen("dev", "com.localify.desktop");
    vouch(["dev"], 5 * MIN);
    expect(goingOn(5 * MIN).dictation).toBe(false);
    // Once the user counts it, it is one.
    setDictationApp(temp.db, "com.localify.desktop", true, t0);
    expect(goingOn(5 * MIN).dictation).toBe(true);
  });

  it("does not wait for a dictation app the user left out", () => {
    setDictationApp(temp.db, "anomaly.hex", false, t0);
    listen("hex", "anomaly.hex");
    expect(goingOn(0).dictation).toBe(false);
  });

  it("does not wait for a dictation that ended", () => {
    listen("hex", "anomaly.hex");
    recordSpanEnded(temp.db, "listens", { uid: "hex", at: at(20_000), nowMs: t0 + 20_000 });
    expect(goingOn(30_000).dictation).toBe(false);
  });

  it("waits for a call as long as the helper vouches for it", () => {
    recordCallActive(temp.db, {
      uid: "zoom",
      sessionId: "s",
      bundleId: "us.zoom.xos",
      via: "call_app",
      inputDeviceUid: null,
      at: at(0),
      nowMs: t0,
    });
    vouch(["zoom"], 3 * 60 * MIN);
    expect(goingOn(3 * 60 * MIN).call).toBe(true);
    // A helper gone for good leaves the row open: it stops counting.
    expect(goingOn(3 * 60 * MIN + SPAN_VOUCHED_MS).call).toBe(true);
    expect(goingOn(3 * 60 * MIN + SPAN_VOUCHED_MS + 1).call).toBe(false);
  });

  it("stops waiting for a dictation the helper no longer vouches for", () => {
    listen("hex", "anomaly.hex");
    vouch(["hex"], MIN);
    expect(goingOn(MIN + SPAN_VOUCHED_MS).dictation).toBe(true);
    expect(goingOn(MIN + SPAN_VOUCHED_MS + 1).dictation).toBe(false);
  });
});
