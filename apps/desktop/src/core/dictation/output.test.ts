import { buildVocabulary } from "@sondine/core";
import { describe, expect, it } from "vitest";
import { dictationOutput } from "./output";

describe("dictationOutput", () => {
  it("trims and spells the user's names", () => {
    const vocabulary = buildVocabulary({ names: ["Téo"], corrections: [] });
    expect(dictationOutput("  Dis à   Théo que c'est prêt ", vocabulary)).toBe(
      "Dis à Téo que c'est prêt",
    );
  });

  it("gives nothing for nothing", () => {
    expect(dictationOutput("   ", buildVocabulary({ names: [], corrections: [] }))).toBe("");
  });
});
