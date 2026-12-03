import type { JournalLanguage } from "./journal-prompt";

// A commitment's action with the user in it (Téo, 2026-12-03: « Tenir Moi
// au courant »): the user reads as a pronoun, never as a name. One simple,
// safe rule (Codex, 2026-12-03, after heuristics changed who got what):
// « Verbe {P1} … » and « Verbe à {P1} … » at the head put « me » before the
// verb (« Me tenir au courant », « M'envoyer le devis »), and « Venir
// chercher {P1} » before the second (« Venir me chercher »), unless « et » or
// « ou » joins someone else; anywhere else « moi », where it stands
// (« Donner 200 euros en liquide à moi »). In English, « me » (« Keep me
// posted »). Applied when the journal is written and when a commitment
// written before is read (ADR 028).

/** A French infinitive, as the model writes the action (« tenir », « rendre », « voir »). */
const INFINITIVE = /^\p{L}[\p{L}-]*(?:er|ir|re)$/u;
/** Verbs of coming another infinitive may follow: « Venir me chercher », « Passer me voir ». */
const COMING = /^(?:aller|venir|revenir|passer|repasser)$/iu;
/** « me » elides before a vowel or a mute h. */
const ELIDES = /^[aeiouyhàâäéèêëîïôöùûüœæ]/iu;
/** What may follow the user and still leave them alone: the end, or punctuation. */
const ALONE_AFTER = /^(?:[,.;:!?)]|$|\s+(?!(?:et|ou)(?:\s|$)))/iu;

export function selfAsPronoun(
  text: string,
  selfRef: string | null,
  language: JournalLanguage,
): string {
  if (selfRef === null) return text;
  const self = `{${selfRef}}`;
  if (!text.includes(self)) return text;
  if (language === "en") return text.replaceAll(self, "me");
  return inFrench(text, self);
}

function inFrench(text: string, self: string): string {
  const head = /^(\S+)(\s+)(à\s+)?/u.exec(text);
  const verb = head?.[1] ?? "";
  if (head !== null && INFINITIVE.test(verb) && text.startsWith(self, head[0].length)) {
    const rest = text.slice(head[0].length + self.length);
    if (ALONE_AFTER.test(rest)) return withMe(verb + rest, self);
  }
  // « Venir chercher {P1} »: the second infinitive's object, « me » before it.
  const coming = /^(\S+\s+)(\S+)\s+/u.exec(text);
  if (
    coming !== null &&
    COMING.test((coming[1] ?? "").trim()) &&
    INFINITIVE.test(coming[2] ?? "") &&
    text.startsWith(self, coming[0].length)
  ) {
    const rest = text.slice(coming[0].length + self.length);
    if (ALONE_AFTER.test(rest)) {
      const first = coming[1] ?? "";
      return first + withMe((coming[2] ?? "") + rest, self);
    }
  }
  return text.replaceAll(self, "moi");
}

/** « me » (or « m' ») before the verb at the head; the user's other mentions read « moi ». */
function withMe(text: string, self: string): string {
  const rest = text.replaceAll(self, "moi");
  const upper = rest.charAt(0) !== rest.charAt(0).toLocaleLowerCase("fr");
  const lowered = rest.charAt(0).toLocaleLowerCase("fr") + rest.slice(1);
  const joined = `${ELIDES.test(lowered) ? "m'" : "me "}${lowered}`;
  return upper ? joined.charAt(0).toLocaleUpperCase("fr") + joined.slice(1) : joined;
}

const FRENCH = /(?:^|\s)(?:le|la|les|de|des|du|au|aux|à|et|un|une|en|pour|avec|chez|sur)(?=\s|$)/iu;
const ENGLISH = /(?:^|\s)(?:the|to|and|for|with|of|a|an|on|back|up|about)(?=\s|$)/iu;

/**
 * The language a line was written in, from its own small words, when the
 * pass that wrote it did not say; null when they do not tell: the app's
 * language today is no proof of the one the line was written in.
 */
export function lineLanguage(text: string): JournalLanguage | null {
  const saysFrench = FRENCH.test(text);
  const saysEnglish = ENGLISH.test(text);
  return saysFrench === saysEnglish ? null : saysFrench ? "fr" : "en";
}
