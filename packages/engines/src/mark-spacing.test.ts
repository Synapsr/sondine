import { describe, expect, it } from "vitest";
import type { AsrResult, AsrSegment } from "./contract.ts";
import { markGaps, spaceAfterMarks } from "./mark-spacing.ts";

/** One segment of timed words, a word a second, joined with spaces as the worker writes them. */
function segment(words: readonly string[], from = 0): AsrSegment {
  return {
    startSec: from,
    endSec: from + words.length,
    text: words.join(" "),
    speaker: 0,
    tokens: words.map((word, k) => ({
      startSec: from + k,
      endSec: from + k + 1,
      text: (k === 0 ? "" : " ") + word,
    })),
  };
}

function result(...segments: AsrSegment[]): AsrResult {
  return {
    requestId: "r",
    text: segments.map((each) => each.text).join(" "),
    stop: "complete",
    segments,
    languages: ["fr"],
    provenance: {
      engineId: "dicow-v3.3-large-nemotron-diar",
      engineVersion: "1",
      runtime: "test",
      adapterClass: "product",
      modelSha256: "0".repeat(64),
      config: {},
    },
    metrics: { audioMs: 1000, computeMs: 1 },
  };
}

const spaced = (word: string) => {
  const gaps = markGaps(word);
  const characters = [...word];
  return characters
    .map((character, i) => (gaps.includes(i) ? `${character} ` : character))
    .join("");
};

describe("markGaps", () => {
  it("adds the space DiCoW left out after a mark", () => {
    expect(spaced("jeudi,on")).toBe("jeudi, on");
    expect(spaced("outil,et")).toBe("outil, et");
    expect(spaced("client.Televan")).toBe("client. Televan");
    expect(spaced("général.Il")).toBe("général. Il");
    expect(spaced("honteuse.L'Union")).toBe("honteuse. L'Union");
    expect(spaced("patients.Merci.")).toBe("patients. Merci.");
    expect(spaced("deux,lundi,on")).toBe("deux, lundi, on");
    expect(spaced("lui.Récemment,il")).toBe("lui. Récemment, il");
    expect(spaced("vraiment?Oui")).toBe("vraiment? Oui");
    expect(spaced("ευχαριστώ.Τον")).toBe("ευχαριστώ. Τον");
    expect(spaced("спасибо,друзья")).toBe("спасибо, друзья");
  });

  it("leaves numbers, names with dots, abbreviations, addresses and smileys", () => {
    for (const word of [
      "3,5",
      "10.30",
      "1.000",
      "10:30",
      "sondine.app",
      "README.md",
      "Node.js",
      "ASP.NET",
      "e.g.",
      "U.S.",
      "U.S.A.",
      "J.-C.",
      "M.Dupont",
      ":)",
      ";)",
      "https://sondine.app/Docs",
      "www.Sondine.app",
      "jean.dupont@exemple.com",
      "Jean.Dupont@exemple.com",
      "sondine.Example.com",
      "COVID-19,les",
      "2020,et",
      "ve...faire",
      "conv...ça",
      "C++,Java",
      "a_b,c",
      "Yahoo!",
      "jeudi.",
      "jeudi,",
      ",on",
    ]) {
      expect(markGaps(word), word).toEqual([]);
    }
  });

  it("never writes a space in a language without them", () => {
    for (const word of [
      "今日は,明日",
      "東京.大阪",
      "你好,世界",
      "我们.他们",
      "こんにちは。世界",
      "漢字,abc",
    ]) {
      expect(markGaps(word), word).toEqual([]);
    }
  });

  it("keeps French spacing before marks as it is", () => {
    for (const word of ["?", "!", ":", ";", "quoi", "«", "»"]) expect(markGaps(word)).toEqual([]);
  });
});

describe("spaceAfterMarks", () => {
  it("cuts the word in two, its time shared by the pieces' lengths", () => {
    const before = result(segment(["Pour", "la", "démo", "de", "jeudi,on", "présente"]));
    const { result: after, added } = spaceAfterMarks(before);
    expect(added).toBe(1);
    expect(after.text).toBe("Pour la démo de jeudi, on présente");
    expect(after.segments[0]?.text).toBe(after.text);
    expect(after.segments[0]?.tokens.slice(3)).toEqual([
      { startSec: 3, endSec: 4, text: " de" },
      // « jeudi, » 6 characters and « on » 2 of the word's second: 0.75 and 0.25.
      { startSec: 4, endSec: 4.75, text: " jeudi," },
      { startSec: 4.75, endSec: 5, text: " on" },
      { startSec: 5, endSec: 6, text: " présente" },
    ]);
    // The segment's bounds, voice and every other word as they were.
    expect(after.segments[0]?.startSec).toBe(0);
    expect(after.segments[0]?.endSec).toBe(6);
    expect(after.segments[0]?.speaker).toBe(0);
    expect(after.segments[0]?.tokens.slice(0, 3)).toEqual(before.segments[0]?.tokens.slice(0, 3));
  });

  it("is the same object, byte for byte, when there is nothing to add", () => {
    const before = result(
      segment(["Il", "fait", "3,5", "degrés", "à", "10.30", "sur", "sondine.app."]),
    );
    const out = spaceAfterMarks(before);
    expect(out.added).toBe(0);
    expect(out.result).toBe(before);
  });

  it("keeps a word's leading space and the whole text's joiner", () => {
    const before = result(segment(["Bonjour,Claire."]), segment(["Merci.Au", "revoir."], 1));
    const { result: after, added } = spaceAfterMarks(before);
    expect(added).toBe(2);
    expect(after.text).toBe("Bonjour, Claire. Merci. Au revoir.");
    expect(after.segments[1]?.tokens.map((token) => token.text)).toEqual([
      "Merci.",
      " Au",
      " revoir.",
    ]);
  });

  it("changes nothing in a segment whose words are not its timed words", () => {
    const off: AsrSegment = { ...segment(["jeudi,on", "vient"]), text: "jeudi,on arrive" };
    const before = result(off);
    expect(spaceAfterMarks(before).result).toBe(before);
  });

  it("changes nothing in a segment without timed words", () => {
    const bare: AsrSegment = { ...segment(["jeudi,on"]), tokens: [] };
    const before = result(bare);
    expect(spaceAfterMarks(before).result).toBe(before);
  });
});
