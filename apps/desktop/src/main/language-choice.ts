import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { appLanguage, parseLanguage, type Language } from "../shared/language";

// The language the user chose in Settings, kept by main in Chromium's profile
// (language.json): the menus, the menu bar and the notch speak it from the
// start, before any window opens. The window's storage holds the same choice
// (backups carry it, ADR 048); each window sends it at load and on a change,
// so the two never part for long.

/** The kept choice, or null when there is none or it cannot be read. */
export function readLanguageChoice(path: string): Language | null {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof value === "object" && value !== null && "chosen" in value
      ? parseLanguage(value.chosen)
      : null;
  } catch {
    return null;
  }
}

/** Keeps the choice, or forgets it (null); a failed write only loses it for the next launch. */
export function writeLanguageChoice(path: string, chosen: Language | null): void {
  try {
    if (chosen === null) {
      rmSync(path, { force: true });
      return;
    }
    const temp = `${path}.tmp`;
    writeFileSync(temp, JSON.stringify({ chosen }), { mode: 0o600 });
    renameSync(temp, path);
  } catch {
    // The window sends its choice again at its next load.
  }
}

export interface AppLanguageState {
  /** What main speaks now. */
  current(): Language;
  /** What the user chose, or null. */
  chosen(): Language | null;
  /**
   * What a window sent: its choice, or null for none. Keeps it, and returns
   * the language main speaks when it changed; null when nothing changed or
   * the value is not a choice.
   */
  receive(value: unknown): Language | null;
}

/** Main's language: the kept choice at `path`, else `system` (shared/language.ts). */
export function appLanguageState(path: string, system: Language): AppLanguageState {
  let chosen = readLanguageChoice(path);
  let current = appLanguage(chosen, system);
  return {
    current: () => current,
    chosen: () => chosen,
    receive(value) {
      const next = parseLanguage(value);
      if (next === null && value !== null) return null;
      if (next !== chosen) {
        chosen = next;
        writeLanguageChoice(path, next);
      }
      const language = appLanguage(next, system);
      if (language === current) return null;
      current = language;
      return language;
    },
  };
}
