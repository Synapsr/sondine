import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deleteEpisode } from "./delete-episode";
import { deletePassage } from "./delete-passage";
import { forgetRange } from "./forget-range";
import {
  pruneSondineDictations,
  recordSondineDictation,
  SONDINE_DICTATION_KEEP_MS,
  sondineDictationsBetween,
} from "./sondine-dictations";
import { seedEpisode, t0, tempDatabase, type TempDatabase } from "./test-helpers";

// A dictation's text kept for its episode's transcript (ADR 056) goes with
// what the user deletes: the episode, a passage of it, a forgotten range,
// and on its own once a day old, whether another dictation comes or not.

let temp: TempDatabase;
beforeEach(() => {
  temp = tempDatabase();
});
afterEach(() => temp.cleanup());

const s = (seconds: number) => t0 + seconds * 1000;

function dictation(uid: string, from: number, to: number, nowMs = s(300)) {
  recordSondineDictation(
    temp.db,
    {
      uid,
      startedWallMs: s(from),
      endedWallMs: s(to),
      engineText: "le texte",
      text: "Le texte.",
      model: "parakeet-tdt-0.6b-v3-f16",
      appBundleId: null,
      outcome: "pasted",
    },
    nowMs,
  );
}
const uids = () => sondineDictationsBetween(temp.db, 0, Number.MAX_SAFE_INTEGER).map((d) => d.uid);
const UID = (n: number) => `6f1d6c1e-2f6b-4d61-9d0e-5c3a0f2b1a1${n}`;

describe("a dictation's kept text", () => {
  it("goes with its episode", () => {
    const { episodeId } = seedEpisode(temp.db, [[10, 40]]);
    dictation(UID(1), 12, 18);
    dictation(UID(2), 200, 205);
    deleteEpisode(temp.db, episodeId, { origin: "app", nowMs: s(300) });
    expect(uids()).toEqual([UID(2)]);
  });

  it("goes with a passage it was said in", () => {
    const { episodeId } = seedEpisode(temp.db, [[10, 40]]);
    dictation(UID(1), 12, 18);
    dictation(UID(2), 30, 35);
    deletePassage(temp.db, { episodeId, fromMs: s(11), toMs: s(20), origin: "app", nowMs: s(300) });
    expect(uids()).toEqual([UID(2)]);
  });

  it("goes with a forgotten range, even without an episode", () => {
    dictation(UID(1), 50, 55);
    dictation(UID(2), 200, 205);
    forgetRange(temp.db, { fromWallMs: s(40), toWallMs: s(60), origin: "app", nowMs: s(300) });
    expect(uids()).toEqual([UID(2)]);
  });

  it("is forgotten after a day without waiting for another dictation", () => {
    dictation(UID(1), 50, 55, s(60));
    pruneSondineDictations(temp.db, s(60) + SONDINE_DICTATION_KEEP_MS + 1);
    expect(uids()).toEqual([]);
  });
});
