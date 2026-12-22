import { type AsrEngine } from "@sondine/engines";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Boot, rows, scalar, tempDb, type TempDb } from "../../../test/capture-fixture";
import { fakeEngine, fakeSignals, regionAudioReader } from "../../../test/fake-engine";
import { waitUntil } from "../../../test/support";
import { runEpisodePass } from "../episodes/episode-pass";
import { AnalysisScheduler } from "./scheduler";

// What a pass on this Mac did, kept on its run (ADR 067): DiCoW's runtime ends
// with its capitals and punctuation's outcome, `…, readable large`, as the
// Cloud's does, and a failure's reason is in `engine_config`.

const BOOT = Date.UTC(2026, 11, 22, 8, 0, 0);
const RUNTIME = "sondine-dicow-worker 1 (whisper.cpp 1.8.3)";

let temp: TempDb;
let scheduler: AnalysisScheduler | null;

beforeEach(() => {
  temp = tempDb();
  const boot = new Boot(temp.db, BOOT);
  const mic = boot.run({ startSec: 0 });
  boot.chunks(mic, 0, 120);
  boot.region(mic, 10, 20);
  runEpisodePass(temp.db, { nowMs: boot.wallMs(120), fullScan: true });
  scheduler = null;
});

afterEach(async () => {
  await scheduler?.stop(200);
  temp.cleanup();
});

/** The fake engine, its result's provenance as DiCoW's readable pass leaves it. */
function localEngine(
  outcome: string,
  config: Readonly<Record<string, string | number | boolean>> = {},
): AsrEngine {
  const base = fakeEngine();
  return {
    ...base,
    manifest: { ...base.manifest, runtime: RUNTIME },
    async transcribe(request, options) {
      const result = await base.transcribe(request, options);
      return {
        ...result,
        provenance: {
          ...result.provenance,
          runtime: `${RUNTIME}, readable ${outcome}`,
          config: { ...result.provenance.config, ...config },
        },
      };
    },
  };
}

function start(engine: AsrEngine): void {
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
}

const run = () =>
  rows(
    temp.db,
    "SELECT engine_id, engine_version, engine_runtime, engine_config FROM analysis_runs",
  );

const published = () =>
  waitUntil(
    () => scalar(temp.db, "SELECT state FROM jobs WHERE kind = 'analysis'") === "succeeded",
    {
      label: "published",
    },
  );

describe("a pass on this Mac keeps what its result says (ADR 067)", () => {
  it("names its capitals and punctuation in the run's runtime", async () => {
    start(localEngine("large"));
    await published();
    // The engine claimed stays: only the runtime says more.
    expect(run()).toMatchObject([
      { engine_id: "fake-asr", engine_runtime: `${RUNTIME}, readable large` },
    ]);
  });

  it("keeps a failed pass and its reason", async () => {
    start(localEngine("failed", { readableReason: "timeout" }));
    await published();
    const [row] = run();
    expect(row?.["engine_runtime"]).toBe(`${RUNTIME}, readable failed`);
    expect(JSON.parse(String(row?.["engine_config"]))).toMatchObject({ readableReason: "timeout" });
  });

  it("keeps a pass without its model", async () => {
    start(localEngine("missing"));
    await published();
    expect(run()[0]?.["engine_runtime"]).toBe(`${RUNTIME}, readable missing`);
  });
});
