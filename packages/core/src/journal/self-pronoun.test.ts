import { describe, expect, it } from "vitest";
import { lineLanguage, selfAsPronoun, selfLabelAsRef } from "./self-pronoun";

// Invented actions, none from a real transcript.

describe("the user in a commitment's action", () => {
  it.each([
    // « Verbe {P1} … » at the head: the pronoun goes before the verb.
    ["Tenir {P1} au courant", "Me tenir au courant"],
    ["Rappeler {P1}", "Me rappeler"],
    ["Aider {P1} à déménager", "M'aider à déménager"],
    // « Verbe à {P1} … » right after the head verb, nobody else with the user.
    ["Envoyer à {P1} le devis", "M'envoyer le devis"],
    ["Écrire à {P1} demain", "M'écrire demain"],
    ["Présenter à {P1} le projet", "Me présenter le projet"],
    ["Rembourser à {P1} les billets", "Me rembourser les billets"],
    // A comma, « et » or « ou » that brings no other person leaves the user alone.
    ["Prévenir {P1}, puis réserver", "Me prévenir, puis réserver"],
    ["Prévenir {P1} et réserver la salle", "Me prévenir et réserver la salle"],
    ["Envoyer à {P1} ou poster le devis", "M'envoyer ou poster le devis"],
    // A second infinitive after a verb of coming: « me » before the second.
    ["Venir chercher {P1}", "Venir me chercher"],
    ["Passer voir {P1} demain", "Passer me voir demain"],
    ["Aller chercher {P1} à la gare", "Aller me chercher à la gare"],
    ["Repasser prendre {P1}", "Repasser me prendre"],
  ])("« %s » reads « %s »", (text, read) => {
    expect(selfAsPronoun(text, "P1", "fr")).toBe(read);
  });

  it.each([
    // Anywhere else, « moi » where it stands: who gets it never changes.
    [
      "Donner environ 200 à 300 euros en liquide à {P1}",
      "Donner environ 200 à 300 euros en liquide à moi",
    ],
    ["Envoyer le devis à {P1} avant vendredi", "Envoyer le devis à moi avant vendredi"],
    ["Transmettre le document remis à {P1} à Paul", "Transmettre le document remis à moi à Paul"],
    [
      "Envoyer le courrier destiné uniquement à {P1}",
      "Envoyer le courrier destiné uniquement à moi",
    ],
    ["Donner rendez-vous à {P1} et {P2}", "Donner rendez-vous à moi et {P2}"],
    ["Envoyer à {P1} et {P2} le devis", "Envoyer à moi et {P2} le devis"],
    ["Écrire à {P1} ou à {P2}", "Écrire à moi ou à {P2}"],
    ["Transmettre le devis envoyé à {P1} à {P2}", "Transmettre le devis envoyé à moi à {P2}"],
    ["Venir parler à {P1}", "Venir parler à moi"],
    ["Venir chercher {P1} et {P2}", "Venir chercher moi et {P2}"],
    ["Le rendre à {P1}", "Le rendre à moi"],
    ["Passer chez {P1} samedi", "Passer chez moi samedi"],
    ["S'occuper de {P1}", "S'occuper de moi"],
    ["Envoyer le dossier à {P2}", "Envoyer le dossier à {P2}"],
    // Verbs whose « à » or object is not the user as a person: nothing moves.
    ["Tenir à {P1}", "Tenir à moi"],
    ["Penser à {P1}", "Penser à moi"],
    ["Recourir à {P1} pour la traduction", "Recourir à moi pour la traduction"],
    ["Présenter {P1} à {P2}", "Présenter moi à {P2}"],
    // A comma, « et » or « ou » after the user: others are there too, nothing moves.
    ["Présenter {P1}, {P2} et {P3} au client", "Présenter moi, {P2} et {P3} au client"],
    ["Venir chercher {P1}, {P2} et {P3}", "Venir chercher moi, {P2} et {P3}"],
    ["Prévenir {P1}, Paul et Léa", "Prévenir moi, Paul et Léa"],
    ["Rappeler {P1} ou Paul", "Rappeler moi ou Paul"],
  ])("« %s » keeps who gets it: « %s »", (text, read) => {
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
  it("reads it from its small words, and says nothing when they do not tell", () => {
    expect(lineLanguage("Tenir {P1} au courant")).toBe("fr");
    expect(lineLanguage("Send the quote to {P1}")).toBe("en");
    // After a change of the app's language, the day's setting must not decide.
    expect(lineLanguage("Rappeler {P1}")).toBeNull();
    expect(lineLanguage("Keep {P1} posted")).toBeNull();
  });
});

describe("the user's label written out by an older model", () => {
  // Invented titles, like two real ones: « Moi » written where `{P1}` belongs.
  it.each([
    ["Tenir Moi au courant des projets", "{P1}", "Tenir {P1} au courant des projets"],
    ["Donner de l'argent à Moi pour le loyer", "{P1}", "Donner de l'argent à {P1} pour le loyer"],
    ["Envoyer à Moi, puis à {P2}, le plan", "{P1}", "Envoyer à {P1}, puis à {P2}, le plan"],
  ])("« %s » reads the user where « Moi » stands", (text, _, read) => {
    expect(selfLabelAsRef(text, "P1", "fr")).toBe(read);
  });

  it("leaves « moi » in lower case, and « Moi » that opens a sentence", () => {
    expect(selfLabelAsRef("Tenir moi au courant", "P1", "fr")).toBe("Tenir moi au courant");
    expect(selfLabelAsRef("Moi aussi passer au marché", "P1", "fr")).toBe(
      "Moi aussi passer au marché",
    );
    expect(selfLabelAsRef("Réserver. Moi aussi venir", "P1", "fr")).toBe(
      "Réserver. Moi aussi venir",
    );
    expect(selfLabelAsRef("Appeler Moïse", "P1", "fr")).toBe("Appeler Moïse");
  });

  it("reads the label of the line's language: « Me » in English", () => {
    expect(selfLabelAsRef("Keep Me posted", "P1", "en")).toBe("Keep {P1} posted");
    expect(selfLabelAsRef("Keep Moi posted", "P1", "en")).toBe("Keep Moi posted");
    expect(selfLabelAsRef("Me first, then the others", "P1", "en")).toBe(
      "Me first, then the others",
    );
  });
});
