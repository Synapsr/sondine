import { describe, expect, it } from "vitest";
import { hasSound, hasSpeech, joinPieces, pieceEnd, SAMPLE_RATE } from "./pieces";
import { synthetic } from "./synthetic-audio";

const ms = (samples: number) => Math.round((samples * 1000) / SAMPLE_RATE);

describe("pieceEnd", () => {
  it("cuts in the middle of a pause after a second of speech", () => {
    const audio = synthetic([
      ["speech", 2_000],
      ["silence", 500],
      ["speech", 1_000],
    ]);
    const end = pieceEnd(audio, 0, audio.length);
    expect(end).not.toBeNull();
    expect(ms(end ?? 0)).toBeGreaterThan(2_100);
    expect(ms(end ?? 0)).toBeLessThan(2_400);
  });

  it("does not cut at a breath shorter than the pause", () => {
    const audio = synthetic([
      ["speech", 2_000],
      ["silence", 160],
      ["speech", 1_000],
    ]);
    expect(pieceEnd(audio, 0, audio.length)).toBeNull();
  });

  it("does not cut before a second of speech", () => {
    const audio = synthetic([
      ["speech", 500],
      ["silence", 500],
      ["speech", 500],
    ]);
    expect(pieceEnd(audio, 0, audio.length)).toBeNull();
  });

  it("cuts at a pause still going on at the end of what is known", () => {
    const audio = synthetic([
      ["speech", 1_500],
      ["silence", 400],
    ]);
    expect(pieceEnd(audio, 0, audio.length)).not.toBeNull();
  });

  it("cuts a piece without pauses once it passed eight seconds", () => {
    const audio = synthetic([["speech", 9_000]]);
    const end = pieceEnd(audio, 0, audio.length);
    expect(ms(end ?? 0)).toBeGreaterThanOrEqual(6_000);
    expect(ms(end ?? 0)).toBeLessThanOrEqual(8_000);
  });

  it("finds nothing in silence", () => {
    const audio = synthetic([["silence", 3_000]]);
    expect(pieceEnd(audio, 0, audio.length)).toBeNull();
  });

  it("starts from the piece's own start", () => {
    const audio = synthetic([
      ["speech", 1_500],
      ["silence", 500],
      ["speech", 1_500],
      ["silence", 500],
      ["speech", 500],
    ]);
    const first = pieceEnd(audio, 0, (1_700 * SAMPLE_RATE) / 1000 + 4_000);
    expect(first).not.toBeNull();
    const second = pieceEnd(audio, first ?? 0, audio.length);
    expect(ms(second ?? 0)).toBeGreaterThan(3_500);
  });
});

describe("joinPieces", () => {
  it("joins the texts with one space, skipping empty ones", () => {
    expect(joinPieces([" Bonjour,", "", "ça va ? "])).toBe("Bonjour, ça va ?");
  });
});

describe("hasSpeech", () => {
  it("tells a spoken end from the silence before the key comes up", () => {
    const audio = synthetic([
      ["speech", 2_000],
      ["silence", 600],
      ["speech", 400],
    ]);
    expect(hasSpeech(audio, (2_000 * SAMPLE_RATE) / 1000, (2_600 * SAMPLE_RATE) / 1000)).toBe(
      false,
    );
    expect(hasSpeech(audio, (2_000 * SAMPLE_RATE) / 1000, audio.length)).toBe(true);
  });
});

describe("hasSound", () => {
  it("hears sound in a range's last, incomplete frame", () => {
    const audio = synthetic([
      ["speech", 1_000],
      ["silence", 200],
      ["speech", 10],
    ]);
    const from = (1_000 * SAMPLE_RATE) / 1000;
    expect(hasSound(audio, from, (1_200 * SAMPLE_RATE) / 1000)).toBe(false);
    expect(hasSound(audio, from, audio.length)).toBe(true);
  });
});
