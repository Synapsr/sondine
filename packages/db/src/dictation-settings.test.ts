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
      shortcuts: [{ kind: "chord", keyCode: 49, modifiers: ["control", "option"] }],
      model: "parakeet-ultra-f16",
    });
  });

  it("read Parakeet v3, which Ultra replaced, as Ultra", () => {
    expect(parseDictationSettings({ model: "parakeet-tdt-0.6b-v3-f16" }).model).toBe(
      "parakeet-ultra-f16",
    );
    expect(parseDictationSettings({ model: "whisper-large-v3-turbo-q8" }).model).toBe(
      "whisper-large-v3-turbo-q8",
    );
  });

  it("store what the user chose, and read anything else as the default", () => {
    const saved = setDictationSettings(
      temp.db,
      {
        ...DEFAULT_DICTATION_SETTINGS,
        enabled: true,
        shortcuts: [{ kind: "key", key: "fn" }],
        mode: "tap",
        language: "de",
        pasteLast: { kind: "chord", keyCode: 9, modifiers: ["control", "option"] },
      },
      t0,
    );
    expect(saved.shortcuts).toEqual([{ kind: "key", key: "fn" }]);
    expect(dictationSettings(temp.db)).toMatchObject({
      enabled: true,
      mode: "tap",
      language: "de",
      pasteLast: { kind: "chord", keyCode: 9, modifiers: ["option", "control"] },
    });
    // A double tap needs a chord.
    expect(
      parseDictationSettings({ shortcuts: [{ kind: "key", key: "fn" }], mode: "double-tap" }).mode,
    ).toBe("hold-or-double-tap");
    expect(parseDictationSettings({ language: "Français" }).language).toBe("auto");
    expect(
      parseDictationSettings({ enabled: "yes", shortcut: { kind: "key", key: "caps" }, mode: 3 }),
    ).toEqual(DEFAULT_DICTATION_SETTINGS);
  });

  it("hold ⎋ a second to cancel, for settings stored before it, and keep a known choice", () => {
    const stored = { enabled: true, shortcuts: [{ kind: "key", key: "fn" }], sounds: false };
    expect(parseDictationSettings(stored).escapeHoldMs).toBe(1000);
    expect(parseDictationSettings({ ...stored, escapeHoldMs: 3000 }).escapeHoldMs).toBe(3000);
    // A value no row offers is the default.
    expect(parseDictationSettings({ ...stored, escapeHoldMs: 1500 }).escapeHoldMs).toBe(1000);
    expect(parseDictationSettings({ ...stored, escapeHoldMs: "2000" }).escapeHoldMs).toBe(1000);
  });

  it("clean nothing by default, and rewrite only with Claude (ADR 064)", () => {
    const stored = { enabled: true, shortcuts: [{ kind: "key", key: "fn" }] };
    expect(parseDictationSettings(stored)).toMatchObject({ cleanup: "off", cleanupWith: "mac" });
    expect(parseDictationSettings({ ...stored, cleanup: "light" }).cleanup).toBe("light");
    expect(
      parseDictationSettings({ ...stored, cleanup: "rewrite", cleanupWith: "claude" }),
    ).toMatchObject({ cleanup: "rewrite", cleanupWith: "claude" });
    // On this Mac the rewritten level drops words: the light one instead.
    expect(
      parseDictationSettings({ ...stored, cleanup: "rewrite", cleanupWith: "mac" }).cleanup,
    ).toBe("light");
    expect(parseDictationSettings({ ...stored, cleanup: "all", cleanupWith: "gpt" })).toMatchObject(
      {
        cleanup: "off",
        cleanupWith: "mac",
      },
    );
  });

  it("move a single stored shortcut into a list of one, and keep it from then on", () => {
    // As stored before the list (0.23.0): Téo's Fn, held or double-tapped.
    temp.db.statement("INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, ?)").run(
      "dictation.self",
      JSON.stringify({
        ...DEFAULT_DICTATION_SETTINGS,
        shortcuts: undefined,
        enabled: true,
        shortcut: { kind: "key", key: "fn" },
        language: "fr",
      }),
      t0,
    );
    const read = dictationSettings(temp.db);
    expect(read).toMatchObject({
      enabled: true,
      shortcuts: [{ kind: "key", key: "fn" }],
      mode: "hold-or-double-tap",
      language: "fr",
    });
    setDictationSettings(
      temp.db,
      { ...read, shortcuts: [...read.shortcuts, { kind: "key", key: "right-option" }] },
      t0 + 1,
    );
    expect(dictationSettings(temp.db).shortcuts).toEqual([
      { kind: "key", key: "fn" },
      { kind: "key", key: "right-option" },
    ]);
  });

  it("keep the list's first as the single shortcut an older Sondine reads", () => {
    setDictationSettings(
      temp.db,
      {
        ...DEFAULT_DICTATION_SETTINGS,
        shortcuts: [
          { kind: "key", key: "fn" },
          { kind: "key", key: "right-option" },
        ],
      },
      t0,
    );
    const row = temp.db.statement("SELECT value FROM settings WHERE key = 'dictation.self'").get();
    const stored: unknown = JSON.parse(String((row as { value: unknown }).value));
    expect(stored).toMatchObject({ shortcut: { kind: "key", key: "fn" } });
    // This version reads the list, never the single one.
    expect(dictationSettings(temp.db).shortcuts).toHaveLength(2);
  });

  it("keep each shortcut once, at least one, at most four", () => {
    const fn = { kind: "key", key: "fn" } as const;
    const chord = { kind: "chord", keyCode: 49, modifiers: ["control", "option"] } as const;
    expect(
      parseDictationSettings({
        shortcuts: [fn, { ...chord, modifiers: ["option", "control"] }, fn, chord],
      }).shortcuts,
    ).toEqual([fn, { ...chord, modifiers: ["option", "control"] }]);
    expect(parseDictationSettings({ shortcuts: [] }).shortcuts).toEqual(
      DEFAULT_DICTATION_SETTINGS.shortcuts,
    );
    const keys = ["fn", "left-option", "right-option", "right-command", "right-shift"] as const;
    expect(
      parseDictationSettings({ shortcuts: keys.map((key) => ({ kind: "key", key })) }).shortcuts,
    ).toHaveLength(4);
    // A chord among the keys keeps its double tap; the keys take it as a hold.
    expect(parseDictationSettings({ shortcuts: [fn, chord], mode: "double-tap" }).mode).toBe(
      "double-tap",
    );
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
      model: "parakeet-ultra-f16",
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
