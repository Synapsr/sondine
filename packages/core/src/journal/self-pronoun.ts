import type { JournalLanguage } from "./journal-prompt";

// A commitment's action with the user in it (Téo, 2026-12-03: « Tenir Moi
// au courant », « Donner 200 euros en liquide à Moi »): the user's voice reads
// as a pronoun, never as a name. In French the object pronoun goes before the
// infinitive (« Me tenir au courant », « M'envoyer le devis », « Me le
// rendre »), elsewhere « moi » (« Passer chez moi »); in English, « me »
// (« Keep me posted »). Applied when the journal is written and when a
// commitment written before is read, so neither needs the other (ADR 028).

/**
 * Verbs the user goes before as « me » (« Me tenir au courant », « Me donner
 * 50 euros », « M'aider »). Another verb keeps « moi » where it is (« Penser
 * à moi »): moving the pronoun there would change what is said.
 */
const TAKES_ME = new Set([
  "accompagner",
  "aider",
  "amener",
  "apporter",
  "appeler",
  "attendre",
  "avertir",
  "chercher",
  "communiquer",
  "conduire",
  "confirmer",
  "contacter",
  "demander",
  "déposer",
  "dire",
  "donner",
  "écrire",
  "emmener",
  "envoyer",
  "expliquer",
  "fournir",
  "garder",
  "indiquer",
  "informer",
  "inviter",
  "joindre",
  "laisser",
  "louer",
  "montrer",
  "offrir",
  "parler",
  "partager",
  "passer",
  "payer",
  "prêter",
  "présenter",
  "prévenir",
  "raconter",
  "ramener",
  "rappeler",
  "rapporter",
  "recontacter",
  "récupérer",
  "redire",
  "redonner",
  "rejoindre",
  "relancer",
  "remercier",
  "rembourser",
  "rendre",
  "renvoyer",
  "répondre",
  "retourner",
  "retrouver",
  "revoir",
  "signaler",
  "tenir",
  "transférer",
  "transmettre",
  "vendre",
  "voir",
]);
/** Verbs of coming that another verb follows: « Venir me chercher », « Passer me voir ». */
const COMING = new Set(["aller", "passer", "repasser", "revenir", "venir"]);
/** Object pronouns that come between « me » and the verb: « me le rendre ». */
const OBJECT = /^(?:le|la|les)$/iu;
/** « me » elides before a vowel or a mute h. */
const ELIDES = /^[aeiouyhàâäéèêëîïôöùûüœæ]/iu;
/** A past participle: « le devis envoyé à {P1} » is the devis sent to the user. */
const PARTICIPLE = /é(?:e|s|es)?$/iu;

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

interface Word {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

function inFrench(text: string, self: string): string {
  const words: Word[] = [...text.matchAll(/\S+/gu)].map((match) => ({
    text: match[0],
    start: match.index,
    end: match.index + match[0].length,
  }));
  const verb = headVerb(words);
  if (verb !== null) {
    const at = words.indexOf(verb.word);
    // « Tenir {P1} au courant »: the user right after the verb.
    const next = words[at + 1];
    if (next !== undefined && bare(next.text) === self) {
      return withMe(cut(text, next, words[at + 2]), verb.before, self);
    }
    // « Donner 50 euros à {P1} »: the user the only one it goes to, after
    // a thing rather than a participle (« le devis envoyé à {P1} » stays).
    const to = words.findIndex(
      (word, index) =>
        index > at && bare(word.text) === self && words[index - 1]?.text.toLowerCase() === "à",
    );
    const previous = words[to - 2];
    if (
      to !== -1 &&
      previous !== undefined &&
      !PARTICIPLE.test(previous.text) &&
      !otherRecipient(words, to)
    ) {
      const toWord = words[to - 1];
      if (toWord !== undefined) {
        const without = text.slice(0, toWord.start).trimEnd() + text.slice(words[to]?.end ?? 0);
        return withMe(without, verb.before, self);
      }
    }
  }
  return text.replaceAll(self, "moi");
}

/** The word without the punctuation after it. */
const bare = (word: string) => word.replace(/[,.;:!?)]+$/u, "");

/** The text without `word`, the space after it going too. */
function cut(text: string, word: Word, following: Word | undefined): string {
  const punctuation = word.text.slice(bare(word.text).length);
  return (
    text.slice(0, word.start).trimEnd() +
    punctuation +
    (following === undefined ? "" : " " + text.slice(following.start))
  );
}

/** Another « à » that names whom it goes to: « à {P2} », « à la banque », « au comptable ». */
function otherRecipient(words: readonly Word[], selfAt: number): boolean {
  return words.some((word, index) => {
    if (index === selfAt - 1) return false;
    const lower = word.text.toLowerCase();
    if (lower === "au" || lower === "aux") return true;
    if (lower !== "à") return false;
    const after = words[index + 1]?.text ?? "";
    return (
      /^\{P\d+\}/u.test(after) ||
      /^(?:la|le|les|l['’]|un|une|mon|ma|mes|ton|ta|tes|son|sa|ses|notre|nos|votre|vos|leur|leurs)$/iu.test(
        after,
      )
    );
  });
}

/**
 * The verb « me » goes before, and where « me » goes: the first word
 * (« Tenir »), after « le », « la », « les » (« Le rendre » → « Me le
 * rendre »), within « l'envoyer », or the second after a verb of coming
 * (« Venir parler » → « Venir me parler »); null when it is none of these.
 */
function headVerb(words: readonly Word[]): { word: Word; before: number } | null {
  const [first, second] = words;
  if (first === undefined) return null;
  const lower = first.text.toLowerCase();
  const next = second?.text.toLowerCase() ?? "";
  if (second !== undefined && COMING.has(lower) && TAKES_ME.has(next)) {
    return { word: second, before: second.start };
  }
  if (TAKES_ME.has(lower)) return { word: first, before: first.start };
  const elided = /^l['’](.+)$/iu.exec(first.text);
  if (elided !== null && TAKES_ME.has((elided[1] ?? "").toLowerCase())) {
    return { word: first, before: first.start };
  }
  if (second !== undefined && OBJECT.test(lower) && TAKES_ME.has(next)) {
    return { word: second, before: first.start };
  }
  return null;
}

/** « me » (or « m' ») put at `at`; the user's other mentions read « moi ». */
function withMe(text: string, at: number, self: string): string {
  const head = text.slice(0, at).replaceAll(self, "moi");
  const rest = text.slice(at).replaceAll(self, "moi");
  const upper = at === 0 && rest.charAt(0) !== rest.charAt(0).toLocaleLowerCase("fr");
  const lowered = rest.charAt(0).toLocaleLowerCase("fr") + rest.slice(1);
  const joined = `${ELIDES.test(lowered) ? "m'" : "me "}${lowered}`;
  return head + (upper ? joined.charAt(0).toLocaleUpperCase("fr") + joined.slice(1) : joined);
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
