import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { golden } from "../testing/golden";
import { pick, random } from "../testing/random";
import { frNormTokens } from "./fr-norm";
import { phoneticInitials, phoneticKey } from "./phonetic";

// fr-norm and the phonetic keys were sped up (shortcuts for plain ASCII and
// text without digits, a cache): every output must stay the same. The
// digests were made by the code before it.

const PIECES = [
  "Bonjour",
  "à",
  "demain",
  "l'équipe",
  "n°",
  "4",
  "nº12",
  "10h30",
  "à 9 h",
  "1er",
  "2e",
  "3 500",
  "12,50 €",
  "€ 3",
  "15 %",
  "euh",
  "hmm",
  "Ça",
  "naïve",
  "cœur",
  "Œuvre",
  "hôtel",
  "x2",
  "ok",
  "U.S.",
  "e-mail",
  "1 000 000",
  "°C",
  "20°",
  "Saint-Étienne",
  "quatre-vingt",
  "  ",
  "\t",
  "Ārvo",
  "ﬁn",
  "été",
  "AI",
  "l'IA",
  "12:45",
];
const WORDS = [
  "chat",
  "chats",
  "photo",
  "foto",
  "quatre",
  "katre",
  "gâteau",
  "gateau",
  "philippe",
  "filip",
  "xavier",
  "zavier",
  "thomas",
  "tomas",
  "ceci",
  "sessi",
  "garage",
  "ab",
  "a1b2",
  "hhh",
  "aaa",
  "eau",
  "oiseau",
  "wagon",
  "yacht",
];

function texts(seed: number): string[] {
  const rand = random(seed);
  return Array.from({ length: 60 }, () =>
    Array.from({ length: 1 + Math.floor(rand() * 10) }, () => pick(rand, PIECES)).join(
      rand() < 0.2 ? "" : " ",
    ),
  );
}

function cases(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const seed of [1, 2, 3, 4, 5]) {
    for (const language of ["fr", "en"] as const) {
      for (const fillers of ["drop", "keep"] as const) {
        for (const numbers of ["words", "keep"] as const) {
          for (const diacritics of ["keep", "strip"] as const) {
            const options = { language, fillers, numbers, diacritics };
            out[`frNormTokens ${seed} ${JSON.stringify(options)}`] = texts(seed).map((text) =>
              frNormTokens(text, options),
            );
          }
        }
      }
    }
  }
  const rand = random(9);
  const letters = "abcdefghijklmnopqrstuvwxyzéè1";
  const generated = Array.from({ length: 2000 }, () =>
    Array.from({ length: 1 + Math.floor(rand() * 9) }, () => pick(rand, [...letters])).join(""),
  );
  // Twice: the second pass reads the cache.
  out["phoneticKey"] = [...WORDS, ...generated, ...WORDS, ...generated].map((word) =>
    phoneticKey(word),
  );
  out["phoneticInitials"] = [..."abcdefghijklmnopqrstuvwxyzXSKé", ""].map((key) =>
    phoneticInitials(key),
  );
  return out;
}

describe("text normalization", () => {
  it("gives the same tokens and keys as before its rewrite", () => {
    const { want, got } = golden(join(import.meta.dirname, "text-equivalence.golden.json"), cases);
    expect(got).toEqual(want);
  });
});
