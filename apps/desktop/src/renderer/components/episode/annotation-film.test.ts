import { describe, expect, it } from "vitest";
import {
  filmClock,
  filmPlace,
  filmSync,
  shownPiece,
  inkAlpha,
  inkAt,
  pinsBySentence,
  saidBetween,
  strokeAt,
} from "./annotation-film";

const piece = (startMs: number, durationMs: number) => ({
  url: "sondine-media://context/1?v=0123456789abcdef",
  startMs,
  durationMs,
  aspect: 1.6,
});

describe("an annotation's film (ADR 065)", () => {
  // Pieces of one film, the format allows several: a gap between two holds the frame before it.
  const pieces = [piece(-15_000, 15_000), piece(0, 6_000), piece(20_000, 5_000)];

  it("shows the piece of the moment, and where in it", () => {
    expect(filmPlace(pieces, -1_000)).toEqual({ kind: "piece", index: 0, seconds: 14 });
    expect(filmPlace(pieces, 2_500)).toEqual({ kind: "piece", index: 1, seconds: 2.5 });
    expect(filmPlace(pieces, 21_000)).toEqual({ kind: "piece", index: 2, seconds: 1 });
  });

  it("holds the last frame through a gap and after the end", () => {
    expect(filmPlace(pieces, 6_000)).toEqual({ kind: "held", index: 1 });
    expect(filmPlace(pieces, 19_999)).toEqual({ kind: "held", index: 1 });
    expect(filmPlace(pieces, 90_000)).toEqual({ kind: "held", index: 2 });
  });

  it("shows nothing before the first piece, or without film", () => {
    expect(filmPlace(pieces, -20_000)).toEqual({ kind: "none" });
    expect(filmPlace([], 1_000)).toEqual({ kind: "none" });
  });
});

describe("the film following the player", () => {
  it("shows the moment before between two moments, the first before any", () => {
    const pieces = [
      { url: "a", startMs: 135, durationMs: 21_874, aspect: 1.6 },
      { url: "b", startMs: 23_850, durationMs: 34_970, aspect: 1.6 },
    ];
    expect(shownPiece(filmPlace(pieces, -2_000))).toBe(0);
    expect(shownPiece(filmPlace(pieces, 15_000))).toBe(0);
    expect(filmPlace(pieces, 22_500)).toEqual({ kind: "held", index: 0 });
    expect(shownPiece(filmPlace(pieces, 22_500))).toBe(0);
    expect(shownPiece(filmPlace(pieces, 30_000))).toBe(1);
    expect(shownPiece(filmPlace(pieces, 58_900))).toBe(1);
  });

  it("never seeks while a seek is under way", () => {
    // The panel opened at 0:15 while playing: the film seeks, the player moves on meanwhile.
    expect(filmSync({ current: 15, want: 15.6, seeking: true, playing: false, rate: 1 })).toEqual({
      seekTo: null,
      playbackRate: 1,
    });
  });

  it("sets a paused film to the player's place", () => {
    expect(filmSync({ current: 0, want: 15, seeking: false, playing: false, rate: 1 }).seekTo).toBe(
      15,
    );
    expect(
      filmSync({ current: 15.1, want: 15, seeking: false, playing: false, rate: 1 }).seekTo,
    ).toBeNull();
  });

  it("catches a small drift up by its speed while playing, seeks only past a large one", () => {
    const behind = filmSync({ current: 15, want: 15.5, seeking: false, playing: true, rate: 1 });
    expect(behind.seekTo).toBeNull();
    expect(behind.playbackRate).toBeCloseTo(1.1);
    const ahead = filmSync({ current: 15.2, want: 15, seeking: false, playing: true, rate: 2 });
    expect(ahead.playbackRate).toBeCloseTo(1.8);
    expect(filmSync({ current: 10, want: 15, seeking: false, playing: true, rate: 1 }).seekTo).toBe(
      15,
    );
  });
});

describe("the ink over it", () => {
  const stroke = { t0: 1_000, t1: 1_200, pts: [100, 200, 0, 300, 400, 100, 500, 600, 200] };

  it("grows as it was drawn", () => {
    expect(strokeAt(stroke, 999)).toBeNull();
    expect(strokeAt(stroke, 1_000)).toEqual({ path: "M100 200 L100 200", opacity: 1 });
    expect(strokeAt(stroke, 1_150)?.path).toBe("M100 200 L300 400");
    expect(strokeAt(stroke, 1_200)?.path).toBe("M100 200 L300 400 L500 600");
  });

  it("stays 650 ms once lifted, then fades as Hex's does", () => {
    expect(inkAlpha(650)).toBe(1);
    expect(inkAlpha(975)).toBeCloseTo(0.25);
    expect(inkAlpha(1_300)).toBe(0);
    expect(strokeAt(stroke, 1_200 + 650)?.opacity).toBe(1);
    expect(strokeAt(stroke, 1_200 + 1_300)).toBeNull();
    expect(inkAt([stroke, { ...stroke, t0: 5_000, t1: 5_100 }], 1_500)).toHaveLength(1);
  });
});

describe("what was said there", () => {
  const segments = [
    { startMs: 10_000, endMs: 12_000, text: "Regardez ici", label: "Moi" },
    { startMs: 11_000, endMs: 13_000, text: "Oui je vois", label: "Léa" },
    { startMs: 30_000, endMs: 31_000, text: "Plus tard", label: "Moi" },
  ];

  it("takes the sentences of both tracks around the moment, with who said them", () => {
    expect(saidBetween(segments, 9_000, 14_000, (s) => s.label)).toEqual([
      { who: "Moi", text: "Regardez ici", startMs: 10_000 },
      { who: "Léa", text: "Oui je vois", startMs: 11_000 },
    ]);
    expect(saidBetween(segments, 13_000, 29_000, (s) => s.label)).toEqual([]);
  });

  it("says the time into the annotation", () => {
    expect(filmClock(0)).toBe("0:00");
    expect(filmClock(65_400)).toBe("1:05");
  });
});

describe("the transcript's pins", () => {
  it("marks every sentence an annotation filmed, and a pinned item's own", () => {
    const segments = [
      { id: 1, startMs: 0, endMs: 4_000 },
      { id: 2, startMs: 5_000, endMs: 9_000 },
      { id: 3, startMs: 20_000, endMs: 22_000 },
    ];
    const note = { kind: "note", segmentId: 3, atMs: 20_000, annotation: null };
    const film = {
      kind: "annotation",
      segmentId: 1,
      atMs: 3_000,
      annotation: { durationMs: 4_000 },
    };
    const pins = pinsBySentence([note, film], segments);
    expect([...pins.entries()]).toEqual([
      [3, [note]],
      [1, [film]],
      [2, [film]],
    ]);
  });
});
