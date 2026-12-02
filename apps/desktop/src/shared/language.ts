// The language Sondine speaks, the same in the window, the menus, the menu
// bar, the notch and the notifications. The user's choice (Settings ▸
// Language) wins; without one, the first of the Mac's preferred languages
// Sondine speaks, as the site does; else English (ADR 058).
//
// macOS's preferred languages come from `app.getPreferredSystemLanguages()`,
// not `app.getLocale()`: the latter is the language macOS picked for the app
// bundle, English whatever the Mac's when the bundle declared no French.

export type Language = "en" | "fr";

export const LANGUAGES: readonly Language[] = ["en", "fr"];

/** The language of a BCP 47 tag (`fr-CA`, `en_GB`, `fr`), or null when Sondine does not speak it. */
export function languageOfTag(tag: string): Language | null {
  const primary = tag.trim().toLowerCase().split(/[-_]/u)[0];
  return LANGUAGES.find((language) => language === primary) ?? null;
}

/** The first of the Mac's preferred languages Sondine speaks, else English. */
export function systemLanguage(preferred: readonly string[]): Language {
  for (const tag of preferred) {
    const language = languageOfTag(tag);
    if (language !== null) return language;
  }
  return "en";
}

/** A language the user chose, as stored or sent; null for anything else. */
export function parseLanguage(value: unknown): Language | null {
  return LANGUAGES.find((language) => language === value) ?? null;
}

/** What Sondine speaks: the user's choice, else the Mac's language. */
export function appLanguage(chosen: Language | null, system: Language): Language {
  return chosen ?? system;
}
