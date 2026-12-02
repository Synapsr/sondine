import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { parseLanguage, type Language } from "../shared/language";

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
