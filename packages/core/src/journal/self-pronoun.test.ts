import { describe, expect, it } from "vitest";
import { lineLanguage, selfAsPronoun } from "./self-pronoun";

// Invented actions, none from a real transcript.

describe("the user in a commitment's action", () => {
  it.each([
    ["Tenir {P1} au courant", "Me tenir au courant"],
    [
      "Donner environ 200 à 300 euros en liquide à {P1}",
      "Me donner environ 200 à 300 euros en liquide",
    ],
    ["Envoyer le devis à {P1} avant vendredi", "M'envoyer le devis avant vendredi"],
    ["Rappeler {P1}", "Me rappeler"],
    ["Prévenir {P1}, puis réserver", "Me prévenir, puis réserver"],
    ["Habiller {P1}", "M'habiller"],
    ["Le rendre à {P1}", "Me le rendre"],
    ["l'envoyer à {P1}", "me l'envoyer"],
    ["Venir chercher {P1} à la gare", "Venir me chercher à la gare"],
    ["Passer chez {P1} samedi", "Passer chez moi samedi"],
    ["S'occuper de {P1}", "S'occuper de moi"],
    ["Présenter {P1} à {P2}", "Me présenter à {P2}"],
    ["Envoyer le dossier à {P2}", "Envoyer le dossier à {P2}"],
  ])("« %s » reads « %s » in French", (text, read) => {
    expect(selfAsPronoun(text, "P1", "fr")).toBe(read);
  });

  it("reads « me » in English", () => {
    expect(selfAsPronoun("Keep {P1} posted", "P1", "en")).toBe("Keep me posted");
    expect(selfAsPronoun("Give 50 euros in cash to {P1}", "P1", "en")).toBe(
      "Give 50 euros in cash to me",
    );
  });

  it("leaves the text as it is without the user, or when the user is not known", () => {
    expect(selfAsPronoun("Tenir {P2} au courant", "P1", "fr")).toBe("Tenir {P2} au courant");
    expect(selfAsPronoun("Tenir {P1} au courant", null, "fr")).toBe("Tenir {P1} au courant");
  });

  it("reads the same twice: a text already fixed stays as it is", () => {
    const once = selfAsPronoun("Tenir {P1} au courant", "P1", "fr");
    expect(selfAsPronoun(once, "P1", "fr")).toBe(once);
  });
});

describe("a stored line's language", () => {
  it("reads it from its small words, else the app's", () => {
    expect(lineLanguage("Tenir {P1} au courant", "en")).toBe("fr");
    expect(lineLanguage("Send the quote to {P1}", "fr")).toBe("en");
    expect(lineLanguage("Rappeler {P1}", "fr")).toBe("fr");
    expect(lineLanguage("Keep {P1} posted", "en")).toBe("en");
  });
});
