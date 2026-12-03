import { describe, expect, it } from "vitest";
import { guessLanguage } from "./language-guess";

const COHERE = "ar de el en es fr it ja ko nl pl pt vi zh".split(" ");

describe("guessLanguage", () => {
  it("reads the language from its common words", () => {
    expect(guessLanguage("Bonjour, je voudrais dicter un message pour demain.", COHERE)).toBe("fr");
    expect(guessLanguage("Hello, I would like to send the message to you.", COHERE)).toBe("en");
    expect(guessLanguage("Ich glaube, das ist nicht der richtige Weg.", COHERE)).toBe("de");
  });

  it("reads a script of its own", () => {
    expect(guessLanguage("今日はとても良い天気ですね", COHERE)).toBe("ja");
    expect(guessLanguage("Καλημέρα σε όλους", COHERE)).toBe("el");
  });

  it("says nothing when it cannot tell, or for a language the model does not take", () => {
    expect(guessLanguage("Camille", COHERE)).toBeUndefined();
    expect(guessLanguage("", COHERE)).toBeUndefined();
    expect(guessLanguage("Bonjour, je voudrais dicter un message.", ["en", "de"])).toBeUndefined();
  });
});
