import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getEpisodeDetail } from "./episodes-store";
import { loadSelfSpeakers } from "./episode-sources";
import { loadLiveVoiceTurns, publishLive } from "./live";
import { liveVoiceLabel, liveVoiceOf } from "./live-voice";
import { bumpInputGeneration } from "./publish";
import { searchEpisodes } from "./search";
import { seedEpisode, segment, t0, tempDatabase, turn, type TempDatabase } from "./test-helpers";

let temp: TempDatabase;
let episodeId: number;
let trackRunId: number;

beforeEach(() => {
  temp = tempDatabase();
  ({ episodeId, trackRunId } = seedEpisode(temp.db, [[0, 60]]));
  temp.db.statement("UPDATE episodes SET state = 'open', context = 'call'").run();
});
afterEach(() => temp.cleanup());

const publish = (said: readonly (readonly [number, string, string | null])[]) =>
  publishLive(temp.db, {
    episodeId,
    inputGeneration: 1,
    engine: {
      engineId: "parakeet",
      engineVersion: "1",
      engineRuntime: "speech.cpp",
      adapterClass: "product",
      modelSha256: null,
    },
    inputHash: said.map(([, text]) => text).join("|"),
    segments: said.map(([at, text, label]) => segment(trackRunId, at, at + 4, text, label)),
    turns: said.flatMap(([at, , label]) =>
      label === null ? [] : [turn(trackRunId, at, at + 4, label)],
    ),
    nowMs: t0,
  });

const ordinals = () =>
  Object.fromEntries(
    getEpisodeDetail(temp.db, episodeId)?.speakers.map((s) => [s.label, s.ordinal]) ?? [],
  );

describe("the voices of near-live text", () => {
  it("names a voice by its number, and nothing else", () => {
    expect(liveVoiceOf(liveVoiceLabel(12))).toBe(12);
    for (const label of ["input:mic/live/1", "live/mic", "input:live/v2/1/2"]) {
      expect(liveVoiceOf(label)).toBeNull();
    }
  });

  it("keeps each voice's number, whoever is heard first in the text", () => {
    publish([
      [0, "bonjour", "live/v2"],
      [5, "oui", "live/mic"],
      [10, "allons", "live/v1"],
      [15, "voilà", null],
    ]);
    expect(ordinals()).toEqual({ "live/v1": 1, "live/v2": 2, "live/mic": 3 });
    expect(getEpisodeDetail(temp.db, episodeId)?.episode.speakerCount).toBe(3);
    const [found] = searchEpisodes(temp.db, "bonjour", { limit: 1, offset: 0 }).episodes;
    expect(found?.hits[0]?.speakerOrdinal).toBe(2);
    expect(loadLiveVoiceTurns(temp.db, episodeId).map(({ voice }) => voice)).toEqual([2, 1]);
    // Voice 1's words went: voice 2 stays voice 2.
    publish([[0, "bonjour", "live/v2"]]);
    expect(ordinals()).toEqual({ "live/v2": 2 });
  });

  it("names the microphone of a call the user's", () => {
    publish([[0, "bonjour", "live/mic"]]);
    expect(loadSelfSpeakers(temp.db, [episodeId]).get(episodeId)?.label).toBe("live/mic");
  });

  it("shows no speaker while nobody is told apart", () => {
    publish([[0, "bonjour", "input:mic/live/1"]]);
    expect(ordinals()).toEqual({});
    expect(getEpisodeDetail(temp.db, episodeId)?.episode.speakerCount).toBe(0);
  });

  it("is gone with a text made for an older conversation", () => {
    bumpInputGeneration(temp.db, episodeId, t0);
    expect(publish([[0, "bonjour", "live/v1"]])).toMatchObject({ published: false });
    expect(loadLiveVoiceTurns(temp.db, episodeId)).toEqual([]);
  });
});
