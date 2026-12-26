import { addVocabularyWord } from "@sondine/db";
import { type AsrCapabilities } from "@sondine/engines";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Boot, scalar, tempDb, type TempDb } from "../../../test/capture-fixture";
import {
  fakeEngine,
  fakeSignals,
  regionAudioReader,
  type FakeEngine,
} from "../../../test/fake-engine";
import { waitUntil } from "../../../test/support";
import { runEpisodePass } from "../episodes/episode-pass";
import { AnalysisScheduler } from "./scheduler";

// The user's words before the engine transcribes (ADR 046, ADR 067): the
// Vocabulary's list goes with each request to an engine of this Mac that
// takes it, and to no other.

const BOOT = Date.UTC(2026, 11, 24, 8, 0, 0);

let temp: TempDb;
let scheduler: AnalysisScheduler | null;
let episodeId: number;

beforeEach(() => {
  temp = tempDb();
  const boot = new Boot(temp.db, BOOT);
  const mic = boot.run({ startSec: 0 });
  boot.chunks(mic, 0, 120);
  boot.region(mic, 10, 40);
  runEpisodePass(temp.db, { nowMs: boot.wallMs(120), fullScan: true });
  episodeId = Number(scalar(temp.db, "SELECT id FROM episodes"));
  addVocabularyWord(temp.db, { word: "sondine", nowMs: BOOT });
  addVocabularyWord(temp.db, { word: "Localify", heardAs: ["le qualify"], nowMs: BOOT + 1 });
  scheduler = null;
});

afterEach(async () => {
  await scheduler?.stop(200);
  temp.cleanup();
});

function engineWith(capabilities: Partial<AsrCapabilities>): FakeEngine {
  const base = fakeEngine();
  return Object.assign(base, { capabilities: { ...base.capabilities, ...capabilities } });
}

async function transcribed(engine: FakeEngine): Promise<void> {
  const readAudio = regionAudioReader(temp.db);
  scheduler = new AnalysisScheduler({
    db: temp.db,
    engine: () => engine,
    readAudio: () => readAudio,
    signals: fakeSignals().service,
    processes: {
      stopAll: async () => ({ stopped: [], survivors: [] }),
      reap: async () => "other-process",
      residentBytes: async () => null,
    },
    onStatus: () => undefined,
    onFailed: () => undefined,
    log: { info: () => undefined, warn: () => undefined },
    timing: { admissionIntervalMs: 20, idleUnloadMs: 50, rssIntervalMs: 20, swapSettleMs: 0 },
  });
  scheduler.start();
  await waitUntil(
    () => scalar(temp.db, "SELECT state FROM jobs WHERE kind = 'analysis'") === "succeeded",
    { label: "published" },
  );
}

const setEpisode = (column: "size" | "context", value: string) =>
  temp.db.client.prepare(`UPDATE episodes SET ${column} = ? WHERE id = ?`).run(value, episodeId);

describe("the user's words before the engine transcribes", () => {
  it("go to an engine of this Mac that takes them: the list's, the last changed first, as written", async () => {
    setEpisode("size", "conversation");
    const engine = engineWith({ words: { max: 500 } });
    await transcribed(engine);
    expect(engine.requests.length).toBeGreaterThan(0);
    for (const request of engine.requests) expect(request.words).toEqual(["Localify", "sondine"]);
  });

  it("go to no engine that does not take them", async () => {
    setEpisode("size", "conversation");
    const engine = engineWith({});
    await transcribed(engine);
    for (const request of engine.requests) expect(request).not.toHaveProperty("words");
  });

  it("never go to a compute server, even one that would say it takes them", async () => {
    setEpisode("size", "conversation");
    const engine = engineWith({ locality: "remote", words: { max: 500 } });
    await transcribed(engine);
    expect(engine.requests.length).toBeGreaterThan(0);
    for (const request of engine.requests) expect(request).not.toHaveProperty("words");
  });

  it("go with a trace too", async () => {
    setEpisode("size", "trace");
    const engine = engineWith({ words: { max: 500 } });
    await transcribed(engine);
    expect(engine.requests.length).toBeGreaterThan(0);
    for (const request of engine.requests) expect(request.words).toEqual(["Localify", "sondine"]);
  });

  it("go with no medium", async () => {
    setEpisode("size", "conversation");
    setEpisode("context", "media");
    const engine = engineWith({ words: { max: 500 } });
    await transcribed(engine);
    expect(engine.requests.length).toBeGreaterThan(0);
    for (const request of engine.requests) expect(request).not.toHaveProperty("words");
  });
});
