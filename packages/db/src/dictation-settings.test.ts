import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordListenActive, recordSpanEnded } from "./calls";
import {
  dictationApps,
  dictationText,
  listeningApps,
  SONDINE_DICTATION_APP,
} from "./dictation-apps";
import {
  DEFAULT_DICTATION_SETTINGS,
  dictationSettings,
  parseDictationSettings,
  setDictationSettings,
} from "./dictation-settings";
import {
  recordSondineDictation,
  SONDINE_DICTATION_KEEP_MS,
  sondineDictationsBetween,
} from "./sondine-dictations";
import { t0, tempDatabase, type TempDatabase } from "./test-helpers";

let temp: TempDatabase;
beforeEach(() => {
  temp = tempDatabase();
});
afterEach(() => temp.cleanup());

describe("Sondine's own dictation settings", () => {
  it("are off by default, with ⌃⌥Space held and Parakeet", () => {
    expect(dictationSettings(temp.db)).toEqual(DEFAULT_DICTATION_SETTINGS);
    expect(DEFAULT_DICTATION_SETTINGS).toMatchObject({
      enabled: false,
      mode: "hold-or-double-tap",
      pasteLast: null,
      shortcut: { kind: "chord", keyCode: 49, modifiers: ["control", "option"] },
      model: "parakeet-tdt-0.6b-v3-f16",
    });
  });

  it("store what the user chose, and read anything else as the default", () => {
    const saved = setDictationSettings(
      temp.db,
      {
        ...DEFAULT_DICTATION_SETTINGS,
        enabled: true,
        shortcut: { kind: "key", key: "fn" },
        mode: "tap",
        language: "de",
        pasteLast: { kind: "chord", keyCode: 9, modifiers: ["control", "option"] },
      },
      t0,
    );
    expect(saved.shortcut).toEqual({ kind: "key", key: "fn" });
    expect(dictationSettings(temp.db)).toMatchObject({
      enabled: true,
      mode: "tap",
      language: "de",
      pasteLast: { kind: "chord", keyCode: 9, modifiers: ["option", "control"] },
    });
    // A double tap needs a chord.
    expect(
      parseDictationSettings({ shortcut: { kind: "key", key: "fn" }, mode: "double-tap" }).mode,
    ).toBe("hold-or-double-tap");
    expect(parseDictationSettings({ language: "Français" }).language).toBe("auto");
    expect(
      parseDictationSettings({ enabled: "yes", shortcut: { kind: "key", key: "caps" }, mode: 3 }),
    ).toEqual(DEFAULT_DICTATION_SETTINGS);
  });
});

describe("Sondine's own dictations", () => {
  it("count as dictations, take their own text, and are not listed with the apps", () => {
    expect(dictationApps(temp.db).has(SONDINE_DICTATION_APP)).toBe(true);
    expect(dictationText(temp.db, SONDINE_DICTATION_APP)).toBe(true);
    const at = { wallMs: t0, continuousUs: 0 };
    recordListenActive(temp.db, {
      uid: "6f1d6c1e-2f6b-4d61-9d0e-5c3a0f2b1a10",
      sessionId: "s",
      bundleId: SONDINE_DICTATION_APP,
      via: "app",
      at,
      nowMs: t0,
    });
    recordSpanEnded(temp.db, "listens", {
      uid: "6f1d6c1e-2f6b-4d61-9d0e-5c3a0f2b1a10",
      at: { wallMs: t0 + 2_000, continuousUs: 2_000_000 },
      nowMs: t0,
    });
    expect(listeningApps(temp.db, new Set()).map((app) => app.bundleId)).not.toContain(
      SONDINE_DICTATION_APP,
    );
  });

  it("are kept a day, then forgotten", () => {
    const dictation = {
      startedWallMs: t0,
      endedWallMs: t0 + 3_000,
      engineText: "Bonjour",
      text: "Bonjour.",
      model: "parakeet-tdt-0.6b-v3-f16",
      appBundleId: "com.apple.Notes",
      outcome: "pasted" as const,
    };
    recordSondineDictation(temp.db, { ...dictation, uid: "a" }, t0);
    expect(sondineDictationsBetween(temp.db, t0 - 1, t0 + 10_000)).toMatchObject([
      { uid: "a", text: "Bonjour.", outcome: "pasted" },
    ]);
    recordSondineDictation(
      temp.db,
      { ...dictation, uid: "b", outcome: "secure_input" },
      t0 + SONDINE_DICTATION_KEEP_MS + 1,
    );
    expect(sondineDictationsBetween(temp.db, t0 - 1, t0 + 10_000).map((row) => row.uid)).toEqual([
      "b",
    ]);
  });
});
