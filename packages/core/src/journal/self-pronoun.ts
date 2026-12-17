import type { JournalLanguage } from "./journal-prompt";

// A commitment's action with the user in it (Téo, 2026-12-03: « Tenir Moi
// au courant »): the user reads as a pronoun, never as a name. Closed lists,
// no guess (Codex, 2026-12-03, after general rules changed who got what):
// - « Verbe {P1} … » at the head, for a verb whose object is a person
//   (« Me tenir au courant », « Me rappeler »);
// - « Verbe à {P1} … » at the head, for a verb of giving or telling
//   (« M'envoyer le devis », « Me présenter le projet »);
// - « Venir chercher {P1} » after a verb of coming (« Venir me chercher »);
// never when a comma, « et » or « ou » brings another person after the user
// (« Prévenir {P1}, Paul et Léa »). Anywhere else
// « moi », where it stands (« Donner 200 euros en liquide à moi »). In
// English, « me » (« Keep me posted »). Applied when the journal is written
// and when a commitment written before is read (ADR 028).

/** Verbs whose direct object is a person: « Me rappeler », « M'aider ». */
const PERSON_OBJECT = new Set([
  "appeler",
  "rappeler",
  "prévenir",
  "tenir",
  "contacter",
  "recontacter",
  "informer",
  "voir",
  "aider",
  "attendre",
  "chercher",
  "retrouver",
  "rejoindre",
]);
/** Verbs whose « à » is whom it goes to: « M'envoyer », « Me dire ». */
const GOES_TO = new Set([
  "envoyer",
  "renvoyer",
  "donner",
  "redonner",
  "dire",
  "écrire",
  "transmettre",
  "rendre",
  "montrer",
  "prêter",
  "payer",
  "rembourser",
  "expliquer",
  "répondre",
  "demander",
  "passer",
  "confirmer",
  "présenter",
]);
/** Verbs of coming, and what may follow them with the user: « Venir me chercher ». */
const COMING = new Set(["aller", "venir", "revenir", "passer", "repasser"]);
const AFTER_COMING = new Set([...PERSON_OBJECT, "prendre"]);
/** « me » elides before a vowel or a mute h. */
const ELIDES = /^[aeiouyhàâäéèêëîïôöùûüœæ]/iu;
/** Another person after the user: « , {P2} », « , Paul », « et {P2} », « ou à Paul ». */
const WITH_OTHERS = /^(?:\s*,\s*|\s+(?:et|ou)\s+(?:à\s+)?)(?:\{P\d+\}|\p{Lu})/u;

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
  const alone = (at: number) =>
    text.startsWith(self, at) && !WITH_OTHERS.test(text.slice(at + self.length));
  const without = (at: number) => text.slice(at + self.length);
  // « Tenir {P1} au courant », « Envoyer à {P1} le devis ».
  const head = /^(\S+)\s+(à\s+)?/u.exec(text);
  const verb = head?.[1] ?? "";
  const lower = verb.toLocaleLowerCase("fr");
  if (head !== null && alone(head[0].length)) {
    const known = head[2] === undefined ? PERSON_OBJECT.has(lower) : GOES_TO.has(lower);
    if (known) return withMe(verb + without(head[0].length), self);
  }
  // « Venir chercher {P1} »: « me » before the second verb.
  const coming = /^(\S+\s+)(\S+)\s+/u.exec(text);
  const second = coming?.[2] ?? "";
  if (
    coming !== null &&
    COMING.has((coming[1] ?? "").trim().toLocaleLowerCase("fr")) &&
    AFTER_COMING.has(second.toLocaleLowerCase("fr")) &&
    alone(coming[0].length)
  ) {
    return (coming[1] ?? "") + withMe(second + without(coming[0].length), self);
  }
  return text.replaceAll(self, "moi");
}

/** « me » (or « m' ») before the verb; the user's other mentions read « moi ». */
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

/** The user's label as the app wrote it into a line, by language (`voice_self`). */
const SELF_LABEL: Record<JournalLanguage, string> = { fr: "Moi", en: "Me" };

/**
 * A line where an older model wrote the user's label out (« Tenir Moi au
 * courant », Téo's journal, 2026-12-03) read as one with `{P1}`, for
 * `selfAsPronoun` to take. Only the label with its capital, inside a
 * sentence: « moi » in lower case and « Moi » that opens a sentence
 * (« Moi aussi… ») stay as written.
 */
export function selfLabelAsRef(text: string, selfRef: string, language: JournalLanguage): string {
  const label = SELF_LABEL[language];
  const pattern = new RegExp(`(?<=^|[\\s(])${label}(?![\\p{L}\\p{M}'’-])`, "gu");
  return text.replace(pattern, (match, offset: number) => {
    const before = text.slice(0, offset).trimEnd();
    return before === "" || /[.!?…:]$/u.test(before) ? match : `{${selfRef}}`;
  });
}
