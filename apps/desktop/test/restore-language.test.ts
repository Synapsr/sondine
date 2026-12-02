import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appLanguageState } from "../src/main/language-choice";
import {
  applyRendererPrefs,
  readRendererPrefs,
} from "../src/renderer/components/backup/backup-prefs";
import {
  chosenLanguage,
  LANGUAGE_EXPLICIT_KEY,
  LANGUAGE_KEY,
} from "../src/renderer/i18n/language-storage";
import { systemLanguage } from "../src/shared/language";

// A backup restores the window's language, « none » included (ADR 048, ADR
// 058), and main follows what the reloaded window sends it.

const windowStorage = (values: Record<string, string>) => ({
  values,
  getItem: (key: string) => values[key] ?? null,
  setItem: (key: string, value: string) => void (values[key] = value),
  removeItem: (key: string) => void delete values[key],
});

describe("a restore of the window's language", () => {
  it("brings the Mac's language back when the backup had no choice, and main follows", () => {
    const directory = mkdtempSync(join(tmpdir(), "sondine-restore-language-"));
    try {
      // A French Mac: backed up before any choice, then English chosen.
      const mac = systemLanguage(["fr-FR"]);
      const main = appLanguageState(join(directory, "language.json"), mac);
      const store = windowStorage({ [LANGUAGE_EXPLICIT_KEY]: "1" });
      const backup = readRendererPrefs(store);
      expect(backup["sondine.locale"]).toBeUndefined();
      store.setItem(LANGUAGE_KEY, "en");
      expect(main.receive("en")).toBe("en");

      // The restore drops the choice; the reloaded window tells main it has none.
      expect(applyRendererPrefs(backup, store)).toBe(true);
      expect(chosenLanguage(store)).toBeNull();
      expect(main.receive(chosenLanguage(store))).toBe("fr");
      expect(main.chosen()).toBeNull();
      expect(appLanguageState(join(directory, "language.json"), mac).current()).toBe("fr");
    } finally {
      rmSync(directory, { recursive: true });
    }
  });

  it("restores a choice the backup carries", () => {
    const store = windowStorage({ [LANGUAGE_KEY]: "en" });
    expect(applyRendererPrefs({ "sondine.locale": "fr" }, store)).toBe(true);
    expect(chosenLanguage(store)).toBe("fr");
  });

  it("changes nothing when neither has a choice", () => {
    expect(applyRendererPrefs({}, windowStorage({}))).toBe(false);
  });
});
