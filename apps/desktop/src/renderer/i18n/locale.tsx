import { createContext, use, useMemo, useState, type ReactNode } from "react";
import type { SondineBridge } from "../../shared/bridge";
import {
  defineCustomClientStrategy,
  getLocale,
  locales,
  setLocale,
  type Locale,
} from "../paraglide/runtime.js";
import { chosenLanguage, forgetGuessedLanguage, keepChoice } from "./language-storage";

// Paraglide's strategy is: the user's choice ("custom-choice"), then the Mac's
// language main passed through the preload ("custom-system"), then English.
// Main hears the choice at each load and on a change, so the menus, the menu
// bar, the notch and the notifications speak as the window (shared/language.ts).
//
// Paraglide's own localStorage strategy keeps the first language it finds as
// if the user had chosen it: Sondine would stay in the language of its first
// launch. The choice is kept here, only when the user makes it.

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
