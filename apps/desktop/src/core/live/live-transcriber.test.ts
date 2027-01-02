import type { LiveState } from "@sondine/api";
import {
  bumpInputGeneration,
  getEpisodeDetail,
  loadLiveVoiceTurns,
  loadSelfSpeakers,
  publishAnalysis,
  setLiveEnabled,
} from "@sondine/db";
import { EngineError } from "@sondine/engines";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Boot, rows, scalar, tempDb, type Run, type TempDb } from "../../../test/capture-fixture";
import {
  fakeDiarizer,
  talkReader,
  type FakeDiarizer,
  type Talk,
} from "../../../test/fake-diarizer";
import { fakeEngine, regionAudioReader, type FakeEngine } from "../../../test/fake-engine";
import { runEpisodePass } from "../episodes/episode-pass";
import type { ReadTrackAudio } from "../audio/track-audio";
import { LiveTranscriber, type LiveConditions } from "./live-transcriber";
import { LiveVoices } from "./live-voices";

const BOOT = Date.UTC(2026, 10, 8, 10, 0, 0);

let temp: TempDb;
let boot: Boot;
let mic: Run;
let engine: FakeEngine;
let conditions: LiveConditions;
let deletions: number;
let states: { state: LiveState; revision: number }[];
let transcriber: LiveTranscriber | null;
let clock: number;
let reader: (() => ReadTrackAudio) | null;
let voices: LiveVoices | null;

beforeEach(() => {
  temp = tempDb();
  boot = new Boot(temp.db, BOOT);
  mic = boot.run({ startSec: 0 });
  engine = fakeEngine();
  conditions = { onBattery: false, thermalState: "nominal", memoryPressure: "warn" };
  deletions = 0;
  states = [];
  transcriber = null;
  clock = BOOT;
  reader = null;
  voices = null;
  setLiveEnabled(temp.db, true, BOOT);
});

afterEach(async () => {
  await transcriber?.stop();
  temp.cleanup();
});

function live(
  demand: { demanded: ReadonlySet<number>; reads: [number, string][] } | null = null,
): LiveTranscriber {
  transcriber = new LiveTranscriber({
    ...(demand === null
      ? {}
      : {
          demanded: () => demand.demanded,
          onRead: (episodeId, segments) =>
            demand.reads.push(
              ...segments.map((segment): [number, string] => [episodeId, segment.text]),
            ),
        }),
    ...(voices === null ? {} : { voices }),
    db: temp.db,
    engine: () => engine,
    readAudio: () => reader?.() ?? regionAudioReader(temp.db),
    conditions: async () => conditions,
    deletions: () => deletions,
    blocked: () => false,
    onState: (state, revision) => states.push({ state, revision }),
    log: { info: () => undefined, warn: () => undefined },
    now: () => clock,
  });
  return transcriber;
}

/** Speech the helper heard, imported up to `importedSec`, grouped into an open episode. */
function speech(startSec: number, endSec: number | null, importedSec: number): number {
  boot.chunks(mic, 0, importedSec);
  boot.region(mic, startSec, endSec);
  runEpisodePass(temp.db, { nowMs: boot.wallMs(importedSec), fullScan: true });
  return Number(scalar(temp.db, "SELECT id FROM episodes WHERE state = 'open'"));
}

const liveText = (episodeId: number) =>
  getEpisodeDetail(temp.db, episodeId)?.segments.map((segment) => segment.text) ?? [];
const liveRuns = () =>
  Number(scalar(temp.db, "SELECT count(*) FROM analysis_runs WHERE stage = 'asr_live'"));

describe("near-live text", () => {
  it("publishes a finished sentence of an open conversation, once", async () => {
    const episodeId = speech(10, 14, 20);
    const transcriber = live();
    await transcriber.tickOnce();
    expect(liveText(episodeId)).toEqual(["Bonjour Sondine"]);
    expect(getEpisodeDetail(temp.db, episodeId)?.episode.live).toBe(true);
    expect(engine.requests).toHaveLength(1);
    expect(states.at(-1)).toEqual({ state: "ready", revision: 1 });
    // Nothing new: no request and no publish.
    await transcriber.tickOnce();
    expect(engine.requests).toHaveLength(1);
    expect(states.at(-1)?.revision).toBe(1);
    expect(liveRuns()).toBe(1);
    // The speaker is the track, without diarization.
    expect(rows(temp.db, "SELECT label FROM episode_speakers").map((row) => row["label"])).toEqual([
      "input:BuiltInMicrophoneDevice/live/1",
    ]);
  });

  it("waits for a sentence to end, and for its audio to be imported", async () => {
    const episodeId = speech(10, null, 13);
    const transcriber = live();
    await transcriber.tickOnce();
    expect(liveText(episodeId)).toEqual([]);
    // Ended, but the last samples are not imported yet (post-roll included).
    boot.close(mic, 10, 14);
    runEpisodePass(temp.db, { nowMs: boot.wallMs(14), fullScan: true });
    await transcriber.tickOnce();
    expect(liveText(episodeId)).toEqual([]);
    boot.chunks(mic, 13, 20);
    await transcriber.tickOnce();
    expect(liveText(episodeId)).toEqual(["Bonjour Sondine"]);
  });

  it("adds each new sentence without sending the earlier ones again", async () => {
    const episodeId = speech(10, 14, 20);
    const transcriber = live();
    await transcriber.tickOnce();
    boot.chunks(mic, 20, 40);
    boot.region(mic, 30, 34);
    runEpisodePass(temp.db, { nowMs: boot.wallMs(40), fullScan: true });
    await transcriber.tickOnce();
    expect(engine.requests).toHaveLength(2);
    expect(liveText(episodeId)).toEqual(["Bonjour Sondine", "Bonjour Sondine"]);
    expect(liveRuns()).toBe(1);
  });

  it("rests on battery, when hot, with memory critical, or when turned off", async () => {
    speech(10, 14, 20);
    const transcriber = live();
    for (const [change, state] of [
      [{ onBattery: true }, "on-battery"],
      [{ onBattery: null }, "on-battery"],
      [{ thermalState: "serious" }, "hot"],
      [{ memoryPressure: "critical" }, "memory"],
    ] as const) {
      conditions = {
        onBattery: false,
        thermalState: "nominal",
        memoryPressure: "normal",
        ...change,
      };
      await transcriber.tickOnce();
      expect(states.at(-1)?.state).toBe(state);
    }
    conditions = { onBattery: false, thermalState: "nominal", memoryPressure: "normal" };
    setLiveEnabled(temp.db, false, BOOT);
    await transcriber.tickOnce();
    expect(states.at(-1)?.state).toBe("off");
    expect(engine.requests).toHaveLength(0);
  });

  it("drops what it read before a deletion", async () => {
    const episodeId = speech(10, 14, 20);
    engine = fakeEngine({ whileRunning: () => void (deletions += 1) });
    const transcriber = live();
    await transcriber.tickOnce();
    expect(liveText(episodeId)).toEqual([]);
    expect(liveRuns()).toBe(0);
    // Read again, afresh, once nothing else is deleted.
    engine = fakeEngine();
    await transcriber.tickOnce();
    expect(liveText(episodeId)).toEqual(["Bonjour Sondine"]);
  });

  it("stops once the final transcript exists", async () => {
    const episodeId = speech(10, 14, 20);
    const generation = Number(
      scalar(temp.db, `SELECT input_generation FROM episodes WHERE id = ${episodeId}`),
    );
    temp.db
      .statement(
        `INSERT INTO analysis_runs (episode_id, stage, status, engine_id, engine_version, engine_runtime,
           adapter_class, input_hash, input_generation, started_at_ms)
         VALUES (?, 'asr', 'succeeded', 'nemotron', '1', 'speech.cpp', 'product', 'h', ?, ?)`,
      )
      .run(episodeId, generation, BOOT);
    const runId = Number(scalar(temp.db, "SELECT max(id) FROM analysis_runs"));
    publishAnalysis(temp.db, {
      episodeId,
      stage: "asr",
      runId,
      inputGeneration: generation,
      segments: [],
      turns: [],
    });
    const transcriber = live();
    await transcriber.tickOnce();
    await transcriber.tickOnce();
    expect(engine.requests).toHaveLength(0);
    expect(liveRuns()).toBe(0);
  });

  it("tries again a sentence whose audio is not all imported yet", async () => {
    const episodeId = speech(10, 14, 20);
    // The reader still misses its last samples (a chunk not imported).
    reader = () => (range) => ({
      ...regionAudioReader(temp.db)(range),
      missing: [
        { sampleStart: range.sampleEnd - 160, sampleEnd: range.sampleEnd, reason: "unrecorded" },
      ],
    });
    const transcriber = live();
    await transcriber.tickOnce();
    expect(engine.requests).toHaveLength(0);
    reader = null;
    await transcriber.tickOnce();
    expect(liveText(episodeId)).toEqual(["Bonjour Sondine"]);
  });

  it("tries a failed request again after a pause", async () => {
    const episodeId = speech(10, 14, 20);
    engine = fakeEngine({ fail: new EngineError("crashed", "the worker died") });
    const transcriber = live();
    await transcriber.tickOnce();
    expect(liveText(episodeId)).toEqual([]);
    engine = fakeEngine();
    await transcriber.tickOnce();
    // Not yet: 30 s after the failure.
    expect(engine.requests).toHaveLength(0);
    clock += 30_000;
    await transcriber.tickOnce();
    expect(liveText(episodeId)).toEqual(["Bonjour Sondine"]);
  });

  it("stops a request when the Mac is unplugged, and keeps nothing of it", async () => {
    const episodeId = speech(10, 14, 20);
    engine = fakeEngine({ hang: true });
    const transcriber = live();
    const tick = transcriber.tickOnce();
    await waitFor(() => engine.requests.length === 1);
    conditions = { ...conditions, onBattery: true };
    transcriber.wake();
    await tick;
    expect(liveText(episodeId)).toEqual([]);
    await transcriber.tickOnce();
    expect(states.at(-1)?.state).toBe("on-battery");
    expect(engine.unloads).toBeGreaterThan(0);
  });

  it("stops a request at once when something is deleted", async () => {
    const episodeId = speech(10, 14, 20);
    engine = fakeEngine({ hang: true });
    const transcriber = live();
    const tick = transcriber.tickOnce();
    await waitFor(() => engine.requests.length === 1);
    deletions += 1;
    transcriber.deleted();
    await tick;
    expect(liveText(episodeId)).toEqual([]);
    expect(liveRuns()).toBe(0);
  });

  it("leaves to the final pass a closed run's sentence whose audio never came", async () => {
    const episodeId = speech(10, 14, 20);
    boot.endRun(mic, 20);
    reader = () => (range) => ({
      ...regionAudioReader(temp.db)(range),
      missing: [
        {
          sampleStart: range.sampleStart,
          sampleEnd: range.sampleStart + 160,
          reason: "unrecorded",
        },
      ],
    });
    const transcriber = live();
    for (let tick = 0; tick < 30; tick++) await transcriber.tickOnce();
    expect(engine.requests).toHaveLength(0);
    // Given up: no reading every tick any more.
    reader = null;
    await transcriber.tickOnce();
    expect(engine.requests).toHaveLength(0);
    expect(liveText(episodeId)).toEqual([]);
  });

  it("follows the sentence being said, then hands it to the published text", async () => {
    const episodeId = speech(10, null, 14);
    reader = speaking;
    const transcriber = live();
    await transcriber.tickOnce();
    // What was imported of it so far: 10 s to 14 s, pre-roll included.
    expect(transcriber.partial(episodeId)?.text).toBe("Bonjour Sondine");
    expect(liveText(episodeId)).toEqual([]);
    // Nothing new imported: not sent again.
    await transcriber.tickOnce();
    expect(engine.requests).toHaveLength(1);
    boot.chunks(mic, 14, 16);
    await transcriber.tickOnce();
    expect(engine.requests).toHaveLength(2);
    // The sentence ends: its unit publishes and the line goes.
    boot.close(mic, 10, 15);
    boot.chunks(mic, 16, 20);
    runEpisodePass(temp.db, { nowMs: boot.wallMs(20), fullScan: true });
    await transcriber.tickOnce();
    expect(liveText(episodeId)).toEqual(["Bonjour Sondine"]);
    expect(transcriber.partial(episodeId)).toBeNull();
  });

  it("reads a demanded call off and on battery, the sentence being said too, and publishes nothing", async () => {
    setLiveEnabled(temp.db, false, BOOT);
    conditions = { ...conditions, onBattery: true };
    const episodeId = speech(10, null, 14);
    reader = speaking;
    const demand = { demanded: new Set([episodeId]), reads: [] as [number, string][] };
    const transcriber = live(demand);
    await transcriber.tickOnce();
    // The sentence being said is heard at once, and shown nowhere.
    expect(demand.reads).toEqual([[episodeId, "Bonjour Sondine"]]);
    expect(transcriber.partial(episodeId)).toBeNull();
    // Nothing new imported: not read again.
    await transcriber.tickOnce();
    expect(engine.requests).toHaveLength(1);
    boot.close(mic, 10, 15);
    boot.chunks(mic, 14, 20);
    runEpisodePass(temp.db, { nowMs: boot.wallMs(20), fullScan: true });
    await transcriber.tickOnce();
    expect(demand.reads.at(-1)).toEqual([episodeId, "Bonjour Sondine"]);
    expect(liveText(episodeId)).toEqual([]);
    expect(liveRuns()).toBe(0);
  });

  it("sends the sentence being said from its pre-roll to what is imported", async () => {
    speech(10, null, 14);
    reader = speaking;
    await live().tickOnce();
    // 1.5 s of pre-roll before 10 s, up to the 14 s imported.
    expect(engine.requests[0]?.samples.length).toBe(5.5 * 16_000);
  });

  it("shows nothing of a sentence being said that holds deleted speech", async () => {
    const episodeId = speech(10, null, 30);
    reader = speaking;
    temp.db
      .statement(
        `INSERT INTO deleted_ranges
           (scope, track_run_id, sample_start, sample_end, wall_start_ms, wall_end_ms, origin, created_at_ms)
         VALUES ('track_run', ?, ?, ?, ?, ?, 'app', ?)`,
      )
      .run(mic.trackRunId, 20 * 16_000, 22 * 16_000, boot.wallMs(20), boot.wallMs(22), BOOT);
    await live().tickOnce();
    expect(engine.requests).toHaveLength(0);
    expect(transcriber?.partial(episodeId)).toBeNull();
  });

  it("shows no sentence being said while it rests", async () => {
    const episodeId = speech(10, null, 14);
    reader = speaking;
    const transcriber = live();
    await transcriber.tickOnce();
    expect(transcriber.partial(episodeId)).not.toBeNull();
    conditions = { ...conditions, onBattery: true };
    await transcriber.tickOnce();
    expect(transcriber.partial(episodeId)).toBeNull();
  });

  it("publishes again when a region joined while it transcribed", async () => {
    const episodeId = speech(10, 14, 20);
    engine = fakeEngine({ whileRunning: () => bumpInputGeneration(temp.db, episodeId, BOOT) });
    const transcriber = live();
    await transcriber.tickOnce();
    expect(liveText(episodeId)).toEqual([]);
    await transcriber.tickOnce();
    expect(liveText(episodeId)).toEqual(["Bonjour Sondine"]);
    // Read once: the cached text went out at the new generation.
    expect(engine.requests).toHaveLength(1);
  });
});

/** Voice over the whole range read: a sentence still going has no region end to fill up to. */
const speaking = (): ReadTrackAudio => (range) => ({
  samples: new Int16Array(range.sampleEnd - range.sampleStart).fill(1_000),
  missing: [],
});

/** Up to five seconds: a loaded machine takes its time. */
async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(condition()).toBe(true);
}

describe("near-live text with its voices", () => {
  let diarizer: FakeDiarizer;
  let app: Run;
  let talks: Map<number, Talk>;

  beforeEach(() => {
    diarizer = fakeDiarizer();
    engine = fakeEngine({ spread: true });
    talks = new Map();
    reader = () => talkReader(talks);
    app = boot.run({
      startSec: 0,
      trackKey: "app:us.zoom.xos",
      sourceKind: "app",
      bundleId: "us.zoom.xos",
    });
    voices = tellingApart();
  });

  const tellingApart = (loaded: FakeDiarizer | null = diarizer) =>
    new LiveVoices({
      diarizer: () => loaded,
      readAudio: () => talkReader(talks),
      busy: () => false,
      onHeard: () => undefined,
      published: (episodeId) =>
        loadLiveVoiceTurns(temp.db, episodeId).map((turn) => ({
          trackRunId: turn.trackRunId,
          from: turn.sampleStart,
          to: turn.sampleEnd,
          voice: turn.voice,
        })),
      log: { info: () => undefined, warn: () => undefined },
      now: () => clock,
    });

  /** An open conversation of this kind, with what is imported so far. */
  function open(context: string, importedSec: number): number {
    runEpisodePass(temp.db, { nowMs: boot.wallMs(importedSec), fullScan: true });
    temp.db.statement("UPDATE episodes SET context = ?").run(context);
    // No use of the microphone by the app is recorded here: its side joins by hand.
    temp.db.statement("UPDATE episode_regions SET episode_id = 1").run();
    temp.db.statement("DELETE FROM episodes WHERE id > 1").run();
    clock = boot.wallMs(importedSec);
    return Number(scalar(temp.db, "SELECT id FROM episodes WHERE state = 'open'"));
  }

  /** One look, the voices it asks for, and the look that reads them. */
  async function look(transcriber: LiveTranscriber): Promise<void> {
    await transcriber.tickOnce();
    while (await voices?.stepOnce()) /* all of it */ ;
    await transcriber.tickOnce();
  }

  const spoken = (episodeId: number) => {
    const detail = getEpisodeDetail(temp.db, episodeId);
    const ordinals = new Map(
      detail?.speakers.map((speaker) => [speaker.label, speaker.ordinal] as const),
    );
    return detail?.segments.map((segment) => [
      Math.round((segment.startMs - BOOT) / 1000),
      segment.speakerLabel,
      ordinals.get(segment.speakerLabel ?? "") ?? null,
    ]);
  };

  it("names the voices of a call's other side, and the microphone as the user's", async () => {
    boot.chunks(app, 0, 30);
    boot.chunks(mic, 0, 30);
    boot.region(app, 2, 12);
    boot.region(mic, 22, 26);
    talks.set(app.trackRunId, [
      [2, 6, 5],
      [7, 12, 3],
    ]);
    talks.set(mic.trackRunId, [[22, 26, 0]]);
    const episodeId = open("call", 30);
    const transcriber = live();
    await look(transcriber);
    expect(spoken(episodeId)).toEqual([
      [2, "live/v1", 1],
      [7, "live/v2", 2],
      [22, "live/mic", 3],
    ]);
    expect(loadSelfSpeakers(temp.db, [episodeId]).get(episodeId)?.label).toBe("live/mic");
    // The microphone never goes to the diarizer.
    expect([...diarizer.fed.values()]).toEqual([expect.closeTo(14.3, 1)]);
    // Another mic, and a voice known already: the same people.
    const requests = engine.requests.length;
    boot.chunks(app, 30, 50);
    boot.region(app, 34, 40);
    talks.set(app.trackRunId, [...(talks.get(app.trackRunId) ?? []), [34, 40, 3]]);
    open("call", 50);
    await look(transcriber);
    expect(spoken(episodeId)?.at(-1)).toEqual([34, "live/v2", 2]);
    expect(engine.requests).toHaveLength(requests + 1);
  });

  it("tells a room's voices apart on the microphone", async () => {
    boot.chunks(mic, 0, 30);
    boot.region(mic, 2, 12);
    talks.set(mic.trackRunId, [
      [2, 6, 0],
      [7, 12, 1],
    ]);
    const episodeId = open("in_person", 30);
    await look(live());
    expect(spoken(episodeId)).toEqual([
      [2, "live/v1", 1],
      [7, "live/v2", 2],
    ]);
  });

  it("never hears a video, nor a conversation whose kind is not known", async () => {
    boot.chunks(app, 0, 30);
    boot.region(app, 2, 12);
    talks.set(app.trackRunId, [[2, 12, 0]]);
    const episodeId = open("media", 30);
    const transcriber = live();
    await look(transcriber);
    expect(diarizer.fed.size).toBe(0);
    expect(spoken(episodeId)).toEqual([[2, "app:us.zoom.xos/live/1", null]]);
    // It turns out to be a call: what was heard is told apart too.
    open("call", 30);
    await look(transcriber);
    expect(spoken(episodeId)).toEqual([[2, "live/v1", 1]]);
    // And no more once it is a video again.
    open("media", 30);
    await look(transcriber);
    expect(spoken(episodeId)).toEqual([[2, "app:us.zoom.xos/live/1", null]]);
  });

  it("writes a sentence without its voices when they do not come, then with them", async () => {
    boot.chunks(app, 0, 30);
    boot.region(app, 2, 12);
    talks.set(app.trackRunId, [[2, 12, 0]]);
    const episodeId = open("call", 30);
    const transcriber = live();
    await transcriber.tickOnce();
    expect(liveText(episodeId)).toEqual([]);
    clock += 4_000;
    await transcriber.tickOnce();
    expect(spoken(episodeId)).toEqual([[2, "app:us.zoom.xos/live/1", null]]);
    await look(transcriber);
    expect(spoken(episodeId)).toEqual([[2, "live/v1", 1]]);
  });

  it("is today's near-live text without the diarizer", async () => {
    voices = tellingApart(null);
    boot.chunks(app, 0, 30);
    boot.region(app, 2, 12);
    talks.set(app.trackRunId, [[2, 12, 0]]);
    const episodeId = open("call", 30);
    await live().tickOnce();
    expect(spoken(episodeId)).toEqual([[2, "app:us.zoom.xos/live/1", null]]);
  });

  it("keeps the text and its numbers when core starts again", async () => {
    boot.chunks(app, 0, 60);
    boot.region(app, 2, 40);
    talks.set(app.trackRunId, [
      [2, 20, 5],
      [21, 40, 3],
    ]);
    const episodeId = open("call", 60);
    await look(live());
    await transcriber?.stop();
    // A turn of more than 15 s was read in two pieces: published, they are one turn.
    expect(spoken(episodeId)?.map(([from]) => from)).toEqual([2, 15, 21, 35]);
    voices = tellingApart();
    const again = live();
    await again.tickOnce();
    expect(spoken(episodeId)).toEqual([
      [2, "live/v1", 1],
      [21, "live/v2", 2],
    ]);
    boot.chunks(app, 60, 80);
    boot.region(app, 64, 70);
    talks.set(app.trackRunId, [...(talks.get(app.trackRunId) ?? []), [64, 70, 3]]);
    open("call", 80);
    await look(again);
    expect(spoken(episodeId)?.at(-1)).toEqual([64, "live/v2", 2]);
  });

  it("forgets the voices on battery, with a deletion, and while only annotating", async () => {
    boot.chunks(app, 0, 30);
    boot.region(app, 2, 12);
    talks.set(app.trackRunId, [[2, 12, 0]]);
    const episodeId = open("call", 30);
    const transcriber = live({ demanded: new Set([episodeId]), reads: [] });
    await look(transcriber);
    conditions = { ...conditions, onBattery: true };
    await transcriber.tickOnce();
    expect(diarizer.stops).toBe(1);
    while (await voices?.stepOnce()) /* nothing */ ;
    expect(diarizer.fed.size).toBe(1);
    conditions = { ...conditions, onBattery: false };
    await look(transcriber);
    deletions += 1;
    transcriber.deleted();
    expect(voices?.turns(episodeId)).toEqual([]);
  });

  it("asks the diarizer nothing more of a conversation once its text is out", async () => {
    boot.chunks(app, 0, 30);
    boot.region(app, 2, 12);
    talks.set(app.trackRunId, [[2, 6, 0]]);
    const episodeId = open("call", 30);
    const transcriber = live();
    await look(transcriber);
    const fed = [...diarizer.fed];
    temp.db.statement("UPDATE episodes SET state = 'closed', ended_at_ms = ?").run(clock);
    await look(transcriber);
    expect(voices?.turns(episodeId)).toEqual([]);
    expect([...diarizer.fed]).toEqual(fed);
  });

  it("says whose sentence is being said, once its voice is known", async () => {
    boot.chunks(app, 0, 30);
    boot.region(app, 2, null);
    talks.set(app.trackRunId, [
      [2, 10, 0],
      [11, 16, 1],
      [17, 40, 0],
    ]);
    const episodeId = open("call", 30);
    const transcriber = live();
    await look(transcriber);
    expect(spoken(episodeId)).toEqual([
      [2, "live/v1", 1],
      [11, "live/v2", 2],
    ]);
    expect(transcriber.partial(episodeId)).toMatchObject({
      text: "Bonjour Sondine",
      speakerLabel: "live/v1",
    });
  });

  it("writes a turn once when a sentence begins in the end of the last one", async () => {
    boot.chunks(mic, 0, 30);
    boot.region(mic, 2, 14);
    // Its pre-roll reaches into the sentence before it.
    boot.region(mic, 14.1, null);
    talks.set(mic.trackRunId, [
      [2, 10, 0],
      [11, 18, 1],
      [20, 24, 0],
    ]);
    const episodeId = open("in_person", 30);
    const transcriber = live();
    for (let tick = 0; tick < 4; tick += 1) await look(transcriber);
    expect(spoken(episodeId)).toEqual([
      [2, "live/v1", 1],
      [11, "live/v2", 2],
      [20, "live/v1", 1],
    ]);
    expect(voices?.turns(episodeId)).toHaveLength(3);
  });

  it("does not say again the words it just wrote", async () => {
    boot.chunks(mic, 0, 8);
    boot.region(mic, 2, null);
    talks.set(mic.trackRunId, [
      [2, 5, 0],
      [6, 30, 1],
    ]);
    const episodeId = open("in_person", 8);
    const transcriber = live();
    await transcriber.tickOnce();
    expect(transcriber.partial(episodeId)?.text).toBe("Bonjour Sondine Bonjour Sondine");
    while (await voices?.stepOnce()) /* all of it */ ;
    // As the first turn is published, before the line is read again.
    const shown: (string | undefined)[] = [];
    vi.spyOn(states, "push").mockImplementation(() =>
      shown.push(transcriber.partial(episodeId)?.text),
    );
    await transcriber.tickOnce();
    expect(spoken(episodeId)).toEqual([[2, "live/v1", 1]]);
    expect(shown).toEqual(["Bonjour Sondine"]);
  });
});
