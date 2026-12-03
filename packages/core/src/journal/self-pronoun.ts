import type { JournalLanguage } from "./journal-prompt";

// A commitment's action with the user in it (Téo, 2026-12-03: « Tenir Moi
// au courant », « Donner 200 euros en liquide à Moi »): the user's voice reads
// as a pronoun, never as a name. In French the object pronoun goes before the
// infinitive (« Me tenir au courant », « M'envoyer le devis », « Me le
// rendre »), elsewhere « moi » (« Passer chez moi »); in English, « me »
// (« Keep me posted »). Applied when the journal is written and when a
// commitment written before is read, so neither needs the other (ADR 028).

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** An infinitive, as the model writes the action (« tenir », « rendre », « voir »). */
const INFINITIVE = /^[\p{L}-]+(?:er|ir|re)$/u;
/** Object pronouns that come between « me » and the verb: « me le rendre ». */
const OBJECT = /^(?:le|la|les|l['’])$/iu;
/** « me » elides before a vowel or a mute h. */
const ELIDES = /^[aeiouyhàâäéèêëîïôöùûüœæ]/iu;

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
  const ref = escape(self);
  const end = "(?=[\\s,.;:!?)]|$)";
  const verb = verbStart(text);
  if (verb !== null) {
    // « à {P1} »: an indirect object, before the action's verb.
    const indirect = new RegExp(`\\s+(?:à|a)\\s+${ref}${end}`, "u");
    if (indirect.test(text)) return withMe(text.replace(indirect, ""), 0, self);
    // « Tenir {P1} au courant »: a direct one, right after the verb.
    const after = new RegExp(`^\\s+${ref}${end}`, "u");
    if (after.test(text.slice(verb.end))) {
      return withMe(text.slice(0, verb.end) + text.slice(verb.end).replace(after, ""), 0, self);
    }
    // « Venir chercher {P1} »: the second verb's.
    const second = /^(\s+)([\p{L}-]+)/u.exec(text.slice(verb.end));
    if (second !== null && INFINITIVE.test(second[2] ?? "")) {
      const at = verb.end + (second[1] ?? "").length;
      const tail = text.slice(at + (second[2] ?? "").length);
      if (after.test(tail))
        return withMe(
          text.slice(0, at + (second[2] ?? "").length) + tail.replace(after, ""),
          at,
          self,
        );
    }
  }
  return text.replaceAll(self, "moi");
}

/** « me » (or « m' ») put at `at`, before the verb it goes with; the user's other mentions read « moi ». */
function withMe(text: string, at: number, self: string): string {
  const before = text.slice(0, at);
  const rest = text.slice(at).replaceAll(self, "moi");
  const head = before.replaceAll(self, "moi");
  const upper = at === 0 && rest.charAt(0) !== rest.charAt(0).toLocaleLowerCase("fr");
  const lowered = at === 0 ? rest.charAt(0).toLocaleLowerCase("fr") + rest.slice(1) : rest;
  const joined = `${ELIDES.test(lowered) ? "m'" : "me "}${lowered}`;
  return head + (upper ? joined.charAt(0).toLocaleUpperCase("fr") + joined.slice(1) : joined);
}

/** Where the leading infinitive ends, after « le », « la », « les » or « l' »; null when it does not start with one. */
function verbStart(text: string): { readonly end: number } | null {
  const words = /^(\S+)(\s+)?(\S+)?/u.exec(text);
  if (words === null) return null;
  const [, first = "", gap = "", second = ""] = words;
  if (INFINITIVE.test(first)) return { end: first.length };
  // « l'envoyer » is one word.
  const elided = /^(l['’])([\p{L}-]+)$/iu.exec(first);
  if (elided !== null && INFINITIVE.test(elided[2] ?? "")) return { end: first.length };
  if (OBJECT.test(first) && INFINITIVE.test(second)) {
    return { end: first.length + gap.length + second.length };
  }
  return null;
}

const FRENCH = /(?:^|\s)(?:le|la|les|de|des|du|au|aux|à|et|un|une|en|pour|avec|chez|sur)(?=\s|$)/iu;
const ENGLISH = /(?:^|\s)(?:the|to|and|for|with|of|a|an|on|back|up|about)(?=\s|$)/iu;

/**
 * The language a stored line was written in, from its own small words, for
 * one read after the app's language changed; `fallback` when they say nothing.
 */
export function lineLanguage(text: string, fallback: JournalLanguage): JournalLanguage {
  const saysFrench = FRENCH.test(text);
  const saysEnglish = ENGLISH.test(text);
  return saysFrench === saysEnglish ? fallback : saysFrench ? "fr" : "en";
}
