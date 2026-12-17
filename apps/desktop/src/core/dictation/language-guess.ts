// The language of a few words, for a dictation model that cannot tell it
// itself (Cohere Transcribe 03-2026) while the user chose « Automatique » (ADR 056).
// Parakeet hears the language and writes it, but does not say which: this
// reads it from its text, by script for the languages written in their own,
// and by their most common short words for the others. Never sure of a
// language it saw fewer than two of its words for.

const SCRIPTS: readonly (readonly [string, RegExp])[] = [
  ["ja", /[぀-ヿ]/gu],
  ["ko", /[가-힯]/gu],
  ["zh", /[一-鿿]/gu],
  ["ar", /[؀-ۿ]/gu],
  ["el", /[Ͱ-Ͽ]/gu],
  ["ru", /[Ѐ-ӿ]/gu],
];

const WORDS: Readonly<Record<string, readonly string[]>> = {
  en: "the and is are to of you it that this with for have not what i we".split(" "),
  fr: "le la les et est un une des je tu nous vous pour que pas dans ce qui avec sur".split(" "),
  de: "der die das und ist nicht ich sie es ein eine mit zu auf den wir".split(" "),
  es: "el la los las y es un una que de en por para no con yo lo".split(" "),
  it: "il lo la gli le e è un una che di non per con io sono".split(" "),
  pt: "o a os as e é um uma que de não para com eu em do da".split(" "),
  nl: "de het een en is niet ik je dat van met voor op zijn".split(" "),
  pl: "i w nie na to jest że się z do jak co ja".split(" "),
};

/**
 * The language `text` is written in, among `languages` (BCP 47 primary tags),
 * or undefined when it cannot tell.
 */
export function guessLanguage(text: string, languages: readonly string[]): string | undefined {
  const takes = new Set(languages);
  let best: { language: string; count: number } | undefined;
  for (const [language, script] of SCRIPTS) {
    const count = text.match(script)?.length ?? 0;
    if (takes.has(language) && count >= 2 && (best === undefined || count > best.count)) {
      best = { language, count };
    }
  }
  if (best !== undefined) return best.language;
  const words = text
    .toLowerCase()
    .split(/[^\p{L}']+/u)
    .flatMap((word) => word.split("'"))
    .filter((word) => word !== "");
  let second = 0;
  for (const [language, common] of Object.entries(WORDS)) {
    if (!takes.has(language)) continue;
    const known = new Set(common);
    const count = words.filter((word) => known.has(word)).length;
    if (best === undefined || count > best.count) {
      second = best?.count ?? 0;
      best = { language, count };
    } else if (count > second) {
      second = count;
    }
  }
  return best !== undefined && best.count >= 2 && best.count > second ? best.language : undefined;
}
