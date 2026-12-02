import { describe, expect, it } from "vitest";
import {
  chosenLanguage,
  forgetGuessedLanguage,
  LANGUAGE_EXPLICIT_KEY,
  LANGUAGE_KEY,
} from "./language-storage";

const storage = (values: Record<string, string>) => ({
  values,
  getItem: (key: string) => values[key] ?? null,
  setItem: (key: string, value: string) => void (values[key] = value),
  removeItem: (key: string) => void delete values[key],
});

describe("the language chosen in Settings", () => {
  it("is what the window keeps", () => {
    expect(chosenLanguage(storage({ [LANGUAGE_KEY]: "fr" }))).toBe("fr");
    expect(chosenLanguage(storage({ [LANGUAGE_KEY]: "en" }))).toBe("en");
  });

  it("is none without a choice, a readable storage or a language Sondine speaks", () => {
    expect(chosenLanguage(storage({}))).toBeNull();
    expect(chosenLanguage(null)).toBeNull();
    expect(chosenLanguage(storage({ [LANGUAGE_KEY]: "de" }))).toBeNull();
    expect(
      chosenLanguage({
        getItem: () => {
          throw new Error("SecurityError");
        },
      }),
    ).toBeNull();
  });
});

describe("the language kept by an earlier version", () => {
  it("drops an English it may have guessed, once", () => {
    const kept = storage({ [LANGUAGE_KEY]: "en" });
    forgetGuessedLanguage(kept);
    expect(chosenLanguage(kept)).toBeNull();
    expect(kept.values[LANGUAGE_EXPLICIT_KEY]).toBe("1");
  });

  it("keeps a French that was chosen", () => {
    const kept = storage({ [LANGUAGE_KEY]: "fr" });
    forgetGuessedLanguage(kept);
    expect(chosenLanguage(kept)).toBe("fr");
  });

  it("keeps an English chosen since", () => {
    const kept = storage({ [LANGUAGE_KEY]: "en", [LANGUAGE_EXPLICIT_KEY]: "1" });
    forgetGuessedLanguage(kept);
    expect(chosenLanguage(kept)).toBe("en");
  });

  it("marks a first launch, so a later choice of English stays", () => {
    const kept = storage({});
    forgetGuessedLanguage(kept);
    kept.setItem(LANGUAGE_KEY, "en");
    forgetGuessedLanguage(kept);
    expect(chosenLanguage(kept)).toBe("en");
  });
});
