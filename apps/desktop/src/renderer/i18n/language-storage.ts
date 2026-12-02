import { parseLanguage, type Language } from "../../shared/language";

// Where the window keeps the language the user chose (ADR 058). Without JSX or
// Paraglide, so backups and main's tests read the same keys.

/** The user's choice; backups carry it (BACKUP_RENDERER_KEYS). */
export const LANGUAGE_KEY = "sondine.locale";
/** Set once LANGUAGE_KEY holds only what the user chose (forgetGuessedLanguage). */
export const LANGUAGE_EXPLICIT_KEY = "sondine.locale.explicit";

type LanguageStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The language the user chose in Settings, or null when none was. */
export function chosenLanguage(storage: Pick<Storage, "getItem"> | null): Language | null {
  try {
    return parseLanguage(storage?.getItem(LANGUAGE_KEY) ?? null);
  } catch {
    return null;
  }
}

/**
 * Up to 0.16 the language found at the first launch was kept as a choice, and
 * a packaged build always found English (it declared no French to macOS): a
 * kept « en » may never have been chosen and is dropped, once, so the Mac's
 * language applies; a kept « fr » was chosen.
 */
export function forgetGuessedLanguage(storage: LanguageStorage | null): void {
  try {
    if (storage === null || storage.getItem(LANGUAGE_EXPLICIT_KEY) === "1") return;
    if (storage.getItem(LANGUAGE_KEY) !== "fr") storage.removeItem(LANGUAGE_KEY);
    storage.setItem(LANGUAGE_EXPLICIT_KEY, "1");
  } catch {
    // Without storage there is no choice to keep: the Mac's language applies.
  }
}

/** Keeps the user's choice. */
export function keepChoice(storage: LanguageStorage | null, chosen: Language): void {
  try {
    storage?.setItem(LANGUAGE_KEY, chosen);
  } catch {
    // The choice still reaches main, which keeps it for the menus.
  }
}
