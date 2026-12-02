import { describe, expect, it } from "vitest";
import { appLanguage, languageOfTag, parseLanguage, systemLanguage } from "./language";

describe("Sondine's language", () => {
  it("speaks French on a Mac in French, from France or Canada", () => {
    expect(systemLanguage(["fr-FR"])).toBe("fr");
    expect(systemLanguage(["fr-CA", "en-CA"])).toBe("fr");
    expect(systemLanguage(["fr"])).toBe("fr");
  });

  it("speaks English on a Mac in English", () => {
    expect(systemLanguage(["en-US", "fr-FR"])).toBe("en");
    expect(systemLanguage(["en-GB"])).toBe("en");
  });

  it("takes the first preferred language it speaks", () => {
    expect(systemLanguage(["de-DE", "fr-FR", "en-US"])).toBe("fr");
    expect(systemLanguage(["es-ES", "en-US", "fr-FR"])).toBe("en");
  });

  it("falls back to English when it speaks none of them", () => {
    expect(systemLanguage(["de-DE", "ja-JP"])).toBe("en");
    expect(systemLanguage([])).toBe("en");
  });

  it("reads tags whatever their form, without taking a lookalike", () => {
    expect(languageOfTag("FR_ca")).toBe("fr");
    expect(languageOfTag("fr-Latn-FR")).toBe("fr");
    expect(languageOfTag("fur-IT")).toBeNull();
    expect(languageOfTag("")).toBeNull();
  });

  it("lets the user's choice win over the Mac's language", () => {
    expect(appLanguage("en", systemLanguage(["fr-FR"]))).toBe("en");
    expect(appLanguage("fr", systemLanguage(["en-US"]))).toBe("fr");
    expect(appLanguage(null, systemLanguage(["fr-CA"]))).toBe("fr");
  });

  it("accepts only a language it speaks as a choice", () => {
    expect(parseLanguage("fr")).toBe("fr");
    expect(parseLanguage("en")).toBe("en");
    expect(parseLanguage("fr-FR")).toBeNull();
    expect(parseLanguage("de")).toBeNull();
    expect(parseLanguage(null)).toBeNull();
    expect(parseLanguage(1)).toBeNull();
  });
});
