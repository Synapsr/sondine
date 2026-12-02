import { createContext, use, useMemo, useState, type ReactNode } from "react";
import type { SondineBridge } from "../../shared/bridge";
import { parseLanguage, type Language } from "../../shared/language";
import {
  defineCustomClientStrategy,
  getLocale,
  locales,
  setLocale,
  type Locale,
} from "../paraglide/runtime.js";

// Paraglide's strategy is: the user's choice ("custom-choice"), then the Mac's
// language main passed through the preload ("custom-system"), then English.
// Main hears the choice at each load and on a change, so the menus, the menu
// bar, the notch and the notifications speak as the window (shared/language.ts).
//
// Paraglide's own localStorage strategy keeps the first language it finds as
// if the user had chosen it: Sondine would stay in the language of its first
// launch. The choice is kept here, only when the user makes it.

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
function keepChoice(storage: LanguageStorage | null, chosen: Language): void {
  try {
    storage?.setItem(LANGUAGE_KEY, chosen);
  } catch {
    // The choice still reaches main, which keeps it for the menus.
  }
}

function windowStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function installLanguage(bridge: Pick<SondineBridge, "info" | "setLanguage">): void {
  const { systemLanguage } = bridge.info;
  const storage = windowStorage();
  forgetGuessedLanguage(storage);
  // Paraglide calls setLocale with what it found at its first getLocale:
  // nothing is kept then; LocaleProvider keeps the user's own choice.
  defineCustomClientStrategy("custom-choice", {
    getLocale: () => chosenLanguage(storage) ?? undefined,
    setLocale: () => undefined,
  });
  defineCustomClientStrategy("custom-system", {
    getLocale: () => systemLanguage,
    setLocale: () => undefined,
  });
  document.documentElement.lang = getLocale();
  bridge.setLanguage(chosenLanguage(storage));
}

interface LocaleContextValue {
  readonly locale: Locale;
  readonly locales: readonly Locale[];
  setLocale(locale: Locale): void;
}

const LocaleContext = createContext<LocaleContextValue | null>(null);

/** Re-renders its subtree (keyed on the locale) when the user switches language. */
export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setCurrent] = useState<Locale>(() => getLocale());
  const value = useMemo<LocaleContextValue>(
    () => ({
      locale,
      locales,
      setLocale(next) {
        keepChoice(windowStorage(), next);
        void setLocale(next, { reload: false });
        document.documentElement.lang = next;
        window.sondine.setLanguage(next);
        setCurrent(next);
      },
    }),
    [locale],
  );
  return (
    <LocaleContext value={value}>
      <LocaleScope key={locale}>{children}</LocaleScope>
    </LocaleContext>
  );
}

function LocaleScope({ children }: { children: ReactNode }) {
  return children;
}

export function useLocale(): LocaleContextValue {
  const value = use(LocaleContext);
  if (value === null) throw new Error("useLocale needs a LocaleProvider");
  return value;
}
