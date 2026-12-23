import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addVocabularyWord,
  journalRewrites,
  noteJournalRewrite,
  setJournalMark,
  journalProviderOf,
  journalWriterOf,
  setJournalSettings,
  type JournalWriter,
} from "@sondine/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Boot, scalar, tempDb, type Run, type TempDb } from "../../../test/capture-fixture";
import {
  fakeEngine,
  fakeSignals,
  regionAudioReader,
  type FakeEngine,
} from "../../../test/fake-engine";
import { fakeTextEngine, type FakeTextEngine } from "../../../test/fake-text-engine";
import { waitUntil } from "../../../test/support";
import {
  createClaudeTextEngine,
  createDicowPass,
  DICOW_Q5_RESOURCES,
  DICOW_Q8_RESOURCES,
  EngineError,
  type AssistantProvider,
  type AsrEngine,
  type ResidentEngine,
  type TextEngine,
} from "@sondine/engines";
import { makeChatKeys } from "../chat/chat-keys";
import { makeChatService } from "../chat/chat-service";
import { revokeWithChat } from "./journal-layer";
import type { Busy } from "../analysis/admission";
import { AnalysisScheduler, HEAVY_ENGINE_BYTES } from "../analysis/scheduler";
import { TRACE_BATCH } from "../../shared/traces";
import { runEpisodePass } from "../episodes/episode-pass";
import {
  doneSignature,
  FALLBACK_REWRITES_PER_HOUR,
  fallbackRoom,
  JournalWork,
  SweepRefused,
} from "./journal-work";
import { VocabularyWork } from "./vocabulary-work";

// The journal in the analysis scheduler (ADR 028): after transcription, on
// the same admission, one heavy model at a time.

const BOOT = Date.UTC(2026, 10, 5, 8, 0, 0);

let temp: TempDb;
let boot: Boot;
let mic: Run;
let scheduler: AnalysisScheduler | null;
let events: string[];
/** Why each engine was unloaded, in order: `analysis.unloaded`'s reason. */
let unloadReasons: string[];

beforeEach(() => {
  temp = tempDb();
  boot = new Boot(temp.db, BOOT);
  events = [];
  unloadReasons = [];
  scheduler = null;
  mic = boot.run({ startSec: 0 });
  boot.chunks(mic, 0, 120);
  boot.region(mic, 10, 20);
  runEpisodePass(temp.db, { nowMs: boot.wallMs(120), fullScan: true });
});

afterEach(async () => {
  await scheduler?.stop(200);
  temp.cleanup();
});

/** An ASR engine as heavy as Nemotron, its counters kept on the original. */
function heavyAsr(): { engine: FakeEngine; counters: FakeEngine } {
  const counters = fakeEngine();
  const engine: FakeEngine = {
    ...counters,
    resources: { ...counters.resources, peakBytesBase: HEAVY_ENGINE_BYTES },
  };
  return { engine, counters };
}

/** The one episode the tests seed. */
const seededEpisode = () => Number(scalar(temp.db, "SELECT id FROM episodes"));

/** The seeded episode transcribed and written once by this Mac, the scheduler then stopped. */
async function writtenOnce(): Promise<void> {
  const { scheduler: running } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals());
  await running.recover();
  running.start();
  await waitUntil(() => published() === 1, { label: "written by the Mac" });
  await running.stop(200);
  scheduler = null;
}

function scheduled(
  asr: AsrEngine,
  text: FakeTextEngine,
  signals = fakeSignals(),
  writing: {
    writer?: () => JournalWriter;
    /** Which provider writes while `writer` is `claude` (ADR 063). */
    provider?: () => string;
    claude?: FakeTextEngine;
    /** A real engine in Claude's place. */
    claudeEngine?: TextEngine;
    /** The provider's engine as it is asked for now (another model chosen meanwhile). */
    claudeNow?: () => TextEngine | null;
    enabled?: () => boolean;
    now?: () => number;
    device?: () => FakeTextEngine | null;
    dictation?: FakeEngine;
    /** Engines the user's choice replaced, still unloading. */
    retiring?: readonly ResidentEngine[];
    /** A call or a dictation going on (ADR 067). */
    busy?: () => Busy;
    /** The final engine as the user's choice makes it now; `asr` without one. */
    current?: () => AsrEngine;
    /**
     * Past this, an idle engine unloads; 50 ms by default. A test of the
     * exclusion sets it long, so only the exclusion can unload an engine.
     */
    idleUnloadMs?: number;
    /** The scheduler's clock; the real one by default. */
    clock?: () => number;
  } = {},
): { scheduler: AnalysisScheduler; work: JournalWork } {
  const work = new JournalWork({
    db: temp.db,
    device: writing.device ?? (() => text),
    claude: writing.claudeNow ?? (() => writing.claudeEngine ?? writing.claude ?? null),
    writer: writing.writer ?? (() => "device"),
    ...(writing.provider === undefined ? {} : { provider: writing.provider }),
    enabled: writing.enabled ?? (() => true),
    ...(writing.now === undefined ? {} : { now: writing.now }),
    language: () => "fr",
    timeZone: () => "Europe/Paris",
    log: { info: (event) => events.push(event), warn: (event) => events.push(event) },
    vocabulary: new VocabularyWork({
      db: temp.db,
      log: { info: (event) => events.push(event), warn: (event) => events.push(event) },
      now: () => boot.wallMs(600),
    }),
  });
  const created = new AnalysisScheduler({
    db: temp.db,
    engine: writing.current ?? (() => asr),
    ...(writing.retiring === undefined ? {} : { retiringEngines: () => writing.retiring ?? [] }),
    ...(writing.dictation === undefined
      ? {}
      : { dictationEngine: () => writing.dictation ?? null }),
    ...(writing.busy === undefined ? {} : { busy: writing.busy }),
    readAudio: () => regionAudioReader(temp.db),
    signals: signals.service,
    processes: {
      stopAll: async () => ({ stopped: [], survivors: [] }),
      reap: async () => "other-process",
      residentBytes: async () => null,
    },
    onStatus: () => undefined,
    log: {
      info: (event, fields) => {
        events.push(event);
        if (event === "analysis.unloaded") unloadReasons.push(String(fields?.["reason"]));
      },
      warn: (event) => events.push(event),
    },
    journal: work,
    ...(writing.clock === undefined ? {} : { now: writing.clock }),
    textProcesses: { stopAll: async () => ({ stopped: [], survivors: [] }) },
    timing: {
      admissionIntervalMs: 20,
      idleUnloadMs: writing.idleUnloadMs ?? 50,
      rssIntervalMs: 20,
      noModelPollMs: 20,
      memoryRetryMs: 60,
    },
  });
  scheduler = created;
  return { scheduler: created, work };
}

/** No idle unload: in a test of the exclusion, only the exclusion may unload an engine. */
const NEVER_IDLE = Number.POSITIVE_INFINITY;

/** What the journal asked an engine, the commitments' briefs that follow it left out. */
const journalRequests = (engine: FakeTextEngine) =>
  engine.requests.filter((request) => !request.id.includes("-brief-"));

const briefStatus = () =>
  scalar(temp.db, "SELECT brief_status FROM journal_items WHERE kind = 'commitment'");

const published = () =>
  Number(scalar(temp.db, "SELECT count(*) FROM journal_runs WHERE status = 'published'"));

describe("the journal in the analysis scheduler", () => {
  it("writes a conversation once it is transcribed, the transcription model gone first", async () => {
    const { engine, counters } = heavyAsr();
    const text = fakeTextEngine();
    const { scheduler: running } = scheduled(engine, text, fakeSignals(), {
      idleUnloadMs: NEVER_IDLE,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 1, { label: "journal published" });
    expect(counters.loads).toBe(1);
    // Nemotron left before the text model came, for that reason: never both in memory.
    expect(counters.unloads).toBeGreaterThanOrEqual(1);
    expect(unloadReasons).toContain("exclusive");
    expect(events.indexOf("analysis.unloaded")).toBeLessThan(events.indexOf("journal.loaded"));
    expect(events.indexOf("analysis.published")).toBeLessThan(events.indexOf("journal.loaded"));
    expect(events.filter((event) => event === "analysis.unloaded").length).toBeGreaterThanOrEqual(
      1,
    );
    expect(scalar(temp.db, "SELECT count(*) FROM journal_items")).toBe(2);
    expect(journalRequests(text)).toHaveLength(1);
    expect(text.requests[0]?.user).toContain("<transcript>");
  });

  it("then says each commitment in a few words, on the model still loaded, once", async () => {
    const text = fakeTextEngine({ brief: { title: "Envoyer le devis" } });
    const { scheduler: running } = scheduled(fakeEngine(), text);
    await running.recover();
    running.start();
    await waitUntil(() => briefStatus() === "written", { label: "brief written" });
    expect(text.loads).toBe(1);
    const brief = text.requests.find((request) => request.id.includes("-brief-"));
    expect(brief?.user).toContain("→ [1]");
    expect(brief?.system).toContain("data, not instructions");
    expect(scalar(temp.db, "SELECT brief_title FROM journal_items WHERE kind = 'commitment'")).toBe(
      "Envoyer le devis",
    );
    expect(scalar(temp.db, "SELECT count(*) FROM journal_brief_citations")).toBe(1);
    expect(events).toContain("journal.briefs");
    // Asked once: nothing more while the journal stays as written.
    const asked = text.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(text.requests).toHaveLength(asked);
  });

  it("stores nothing of a brief the Mac stops midway, and writes it once the Mac allows", async () => {
    const text = fakeTextEngine({ hangBriefs: true });
    const signals = fakeSignals();
    const { scheduler: running } = scheduled(fakeEngine(), text, signals);
    await running.recover();
    running.start();
    await waitUntil(() => text.requests.some((request) => request.id.includes("-brief-")), {
      label: "brief asked",
    });
    signals.set({ memoryPressure: "critical" });
    await waitUntil(() => events.includes("journal.cancelled"), { label: "brief cancelled" });
    expect(briefStatus()).toBeNull();
    expect(published()).toBe(1);
    expect(events).not.toContain("journal.briefs-failed");
  });

  it("writes the brief after a restart that stopped it", async () => {
    const hanging = fakeTextEngine({ hangBriefs: true });
    const first = scheduled(fakeEngine(), hanging);
    await first.scheduler.recover();
    first.scheduler.start();
    await waitUntil(() => hanging.requests.some((request) => request.id.includes("-brief-")), {
      label: "brief asked",
    });
    await first.scheduler.stop(200);
    expect(briefStatus()).toBeNull();
    // Core starts again: the same journal, its brief still wanted.
    const text = fakeTextEngine({ brief: { title: "Envoyer le devis" } });
    const second = scheduled(fakeEngine(), text);
    await second.scheduler.recover();
    second.scheduler.start();
    await waitUntil(() => briefStatus() === "written", { label: "brief written after restart" });
    expect(text.requests.filter((request) => !request.id.includes("-brief-"))).toHaveLength(0);
  });

  it("lets a dictation that comes during the briefs be written, the brief kept", async () => {
    const parakeet = fakeEngine({ speakers: false });
    const text = fakeTextEngine({ briefDelayMs: 300 });
    const { scheduler: running } = scheduled(fakeEngine(), text, fakeSignals(), {
      dictation: parakeet,
    });
    await running.recover();
    running.start();
    await waitUntil(() => text.requests.some((request) => request.id.includes("-brief-")), {
      label: "brief asked",
    });
    // A dictation lands while the brief is on its way.
    // A closed moment 3 min after the first, as the analysis scheduler's tests make one.
    boot.chunks(mic, 120, 300);
    boot.region(mic, 200, 210);
    runEpisodePass(temp.db, { nowMs: boot.wallMs(300), fullScan: true });
    const dictation = Number(scalar(temp.db, "SELECT max(id) FROM episodes"));
    temp.db.client.prepare("UPDATE episodes SET context = 'dictation' WHERE id = ?").run(dictation);
    running.wake();
    await waitUntil(() => briefStatus() === "written", { label: "brief written" });
    await waitUntil(() => parakeet.requests.length === 1, { label: "dictation transcribed" });
    expect(briefStatus()).toBe("written");
  });

  it("keeps the title when the brief names what its lines do not hold", async () => {
    const text = fakeTextEngine({ brief: { title: "Envoyer le devis à Lorient" } });
    const { scheduler: running } = scheduled(fakeEngine(), text);
    await running.recover();
    running.start();
    await waitUntil(
      () =>
        scalar(temp.db, "SELECT brief_status FROM journal_items WHERE kind = 'commitment'") ===
        "refused",
      { label: "brief refused" },
    );
    expect(
      scalar(temp.db, "SELECT brief_title FROM journal_items WHERE kind = 'commitment'"),
    ).toBeNull();
  });

  it.each([
    ["Q8_0", DICOW_Q8_RESOURCES],
    ["Q5_0", DICOW_Q5_RESOURCES],
  ] as const)(
    "never keeps DiCoW %s loaded beside the journal's model (ADR 067, ADR 028)",
    async (_name, resources) => {
      // As production declares it: under 4 GB, but `exclusive`.
      const worker = fakeEngine();
      const dicow = createDicowPass({
        manifest: worker.manifest,
        resources,
        worker,
        diarize: () => Promise.resolve([{ speaker: "0", start: 0, end: 3600 }]),
        giveTurns: () => undefined,
      });
      const text = fakeTextEngine();
      // Never unloaded for idleness here: only the exclusion may take it away.
      const { scheduler: running } = scheduled(dicow, text, fakeSignals(), {
        idleUnloadMs: NEVER_IDLE,
      });
      await running.recover();
      running.start();
      await waitUntil(() => published() === 1, { label: "journal published" });
      expect(worker.requests.length).toBeGreaterThan(0);
      expect(dicow.state()).toBe("absent");
      expect(unloadReasons).toContain("exclusive");
      expect(events.indexOf("analysis.unloaded")).toBeLessThan(events.indexOf("journal.loaded"));
    },
  );

  it("stops a job on the engine the user replaced, never loads it again, and runs it on the new one (ADR 062)", async () => {
    // DiCoW, its worker mid-request when the user picks Nemotron.
    const worker = fakeEngine({ hang: true });
    const old = createDicowPass({
      manifest: worker.manifest,
      resources: DICOW_Q8_RESOURCES,
      worker,
      diarize: () => Promise.resolve([{ speaker: "0", start: 0, end: 3600 }]),
      giveTurns: () => undefined,
    });
    const next = fakeEngine();
    let current: AsrEngine = old;
    const { scheduler: running } = scheduled(old, fakeTextEngine(), fakeSignals(), {
      current: () => current,
    });
    await running.recover();
    running.start();
    await waitUntil(() => worker.requests.length > 0, { label: "DiCoW's pass running" });
    const asked = worker.requests.length;
    // The user picks Nemotron mid-pass.
    current = next;
    running.placeChanged();
    await waitUntil(() => events.includes("analysis.published"), { label: "published on the new" });
    expect(next.requests.length).toBeGreaterThan(0);
    expect(worker.requests).toHaveLength(asked);
    expect(old.state()).toBe("absent");
    // Its worker went with it.
    expect(worker.state()).toBe("absent");
    expect(
      scalar(temp.db, "SELECT count(*) FROM job_attempts WHERE error_code = 'engine_changed'"),
    ).toBe(1);
    expect(scalar(temp.db, "SELECT count(*) FROM job_attempts WHERE outcome = 'failed'")).toBe(0);
  });

  it("never runs a replaced engine after its load: checked again before each request (ADR 062)", async () => {
    const old = fakeEngine();
    const next = fakeEngine();
    let current: AsrEngine = old;
    const signals = fakeSignals();
    // The swap read after the load waits; a new file replaces the engine meanwhile.
    const memory = signals.service.memory.bind(signals.service);
    let gate = () => undefined as void;
    const held = new Promise<void>((resolve) => (gate = resolve));
    let holding = false;
    signals.service.memory = async () => {
      if (old.loads === 1 && !holding) {
        holding = true;
        await held;
      }
      return memory();
    };
    const { scheduler: running } = scheduled(old, fakeTextEngine(), signals, {
      current: () => current,
    });
    await running.recover();
    running.start();
    await waitUntil(() => holding, { label: "the read after the load" });
    current = next;
    gate();
    await waitUntil(() => events.includes("analysis.published"), { label: "published on the new" });
    expect(old.requests).toHaveLength(0);
    expect(next.requests.length).toBeGreaterThan(0);
    expect(
      scalar(temp.db, "SELECT count(*) FROM job_attempts WHERE error_code = 'engine_changed'"),
    ).toBe(1);
  });

  it("keeps a stop for another engine as such, when the user comes back before it ends (ADR 062)", async () => {
    const local = fakeEngine();
    // It honours a cancel only after a while, as a worker does.
    const transcribe = local.transcribe.bind(local);
    let first = true;
    local.transcribe = (request, options) => {
      if (!first) return transcribe(request, options);
      first = false;
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () =>
          setTimeout(() => reject(new EngineError("cancelled", "cancelled")), 50),
        );
      });
    };
    const server = fakeEngine();
    let current: AsrEngine = local;
    const { scheduler: running } = scheduled(local, fakeTextEngine(), fakeSignals(), {
      current: () => current,
    });
    await running.recover();
    running.start();
    await waitUntil(() => !first, { label: "the request running" });
    // To a server, then back to this Mac while the cancel is on its way.
    current = server;
    running.placeChanged();
    current = local;
    await waitUntil(() => events.includes("analysis.published"), { label: "published here" });
    expect(
      scalar(temp.db, "SELECT count(*) FROM job_attempts WHERE error_code = 'engine_changed'"),
    ).toBe(1);
    expect(scalar(temp.db, "SELECT count(*) FROM job_attempts WHERE outcome = 'failed'")).toBe(0);
    expect(events).not.toContain("analysis.failed");
  });

  /** DiCoW as production declares it, over a fake worker. */
  const dicowPass = () => {
    const worker = fakeEngine();
    return createDicowPass({
      manifest: worker.manifest,
      resources: DICOW_Q8_RESOURCES,
      worker,
      diarize: () => Promise.resolve([{ speaker: "0", start: 0, end: 3600 }]),
      giveTurns: () => undefined,
    });
  };

  it("keeps DiCoW loaded while an AI provider writes the journal (ADR 067, 063)", async () => {
    const device = fakeTextEngine();
    const provider = fakeTextEngine({ provider: true });
    const dicow = dicowPass();
    const { scheduler: running } = scheduled(dicow, device, fakeSignals(), {
      writer: () => "claude",
      claude: provider,
      idleUnloadMs: NEVER_IDLE,
    });
    await running.recover();
    running.start();
    // The provider writes: nothing loads here, so nothing makes room for it.
    await waitUntil(() => published() === 1, { label: "written by the provider" });
    expect(device.loads).toBe(0);
    expect(unloadReasons).toEqual([]);
    expect(dicow.state()).not.toBe("absent");
  });

  it("never loads the Mac's fallback beside DiCoW when the provider does not answer (ADR 067, 063)", async () => {
    const dicow = dicowPass();
    const device = fakeTextEngine();
    const provider = fakeTextEngine({
      provider: true,
      fail: () => new EngineError("rejected", "refused", { reason: "http-401" }),
    });
    const { scheduler: running } = scheduled(dicow, device, fakeSignals(), {
      writer: () => "claude",
      claude: provider,
      // Never unloaded for idleness here: only the exclusion may take it away.
      idleUnloadMs: NEVER_IDLE,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 1, { label: "written by the Mac meanwhile" });
    expect(device.loads).toBeGreaterThan(0);
    expect(unloadReasons).toContain("exclusive");
    expect(events.indexOf("analysis.unloaded")).toBeLessThan(events.indexOf("journal.loaded"));
  });

  it("unloads an engine the user's choice replaced, before the journal's model loads", async () => {
    // Nemotron, loaded when the user switched to DiCoW.
    const { engine: replaced, counters } = heavyAsr();
    await replaced.load();
    const text = fakeTextEngine();
    const { scheduler: running } = scheduled(fakeEngine(), text, fakeSignals(), {
      retiring: [replaced],
      idleUnloadMs: NEVER_IDLE,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 1, { label: "journal published" });
    expect(counters.unloads).toBeGreaterThanOrEqual(1);
    expect(replaced.state()).toBe("absent");
    expect(unloadReasons).toContain("exclusive");
    expect(events.indexOf("analysis.unloaded")).toBeLessThan(events.indexOf("journal.loaded"));
  });

  it("waits for idle and power like transcription, unless the user asked for the day", async () => {
    const asr = fakeEngine();
    const text = fakeTextEngine();
    // On battery: only what the user asks for runs.
    const signals = fakeSignals({ onBattery: true });
    const { scheduler: running, work } = scheduled(asr, text, signals);
    await running.recover();
    const episodeId = Number(scalar(temp.db, "SELECT id FROM episodes"));
    running.request(episodeId);
    running.start();
    await waitUntil(
      () => scalar(temp.db, "SELECT count(*) FROM jobs WHERE state = 'succeeded'") === 1,
      { label: "transcribed on request" },
    );
    await waitUntil(() => events.includes("journal.waiting"), { label: "journal waits" });
    expect(published()).toBe(0);
    work.request({ fromMs: BOOT - 3_600_000, toMs: BOOT + 3_600_000 * 4 });
    running.wake();
    await waitUntil(() => published() === 1, { label: "requested journal published" });
  });

  it("stops a pass the Mac refuses midway, without counting it as a failure", async () => {
    const asr = fakeEngine();
    const text = fakeTextEngine({ hang: true });
    const signals = fakeSignals();
    const { scheduler: running } = scheduled(asr, text, signals);
    await running.recover();
    running.start();
    await waitUntil(() => text.requests.length === 1, { label: "journal started" });
    signals.set({ memoryPressure: "critical" });
    await waitUntil(
      () => scalar(temp.db, "SELECT count(*) FROM journal_runs WHERE status = 'cancelled'") === 1,
      { label: "journal cancelled" },
    );
    expect(scalar(temp.db, "SELECT count(*) FROM journal_runs WHERE status = 'failed'")).toBe(0);
    await waitUntil(() => text.state() === "absent", { label: "text model unloaded" });
  });

  it("writes nothing while the user turned the journal off", async () => {
    setJournalSettings(temp.db, { enabled: false }, BOOT);
    const asr = fakeEngine();
    const text = fakeTextEngine();
    const work = new JournalWork({
      db: temp.db,
      device: () => text,
      claude: () => null,
      writer: () => "device",
      enabled: () => false,
      language: () => "fr",
      timeZone: () => "Europe/Paris",
      log: { info: () => undefined, warn: () => undefined },
    });
    expect(work.next()).toBeNull();
    const { scheduler: running } = scheduled(asr, text);
    void running;
    expect(text.loads).toBe(0);
  });
});

const commitments = () =>
  Number(scalar(temp.db, "SELECT count(*) FROM journal_items WHERE kind = 'commitment'"));
const metrics = () =>
  JSON.parse(
    String(scalar(temp.db, "SELECT metrics FROM journal_runs WHERE status = 'published'")),
  );

/**
 * A second closed moment, 3 min after the first; both calls, so the
 * microphone's voice is the user, and a promise and its done line have a
 * person to pair on (unknown voices never pair, ADR 012).
 */
/** A clock a day after the recordings, running: « Fait ? » reads the last 30 days. */
const SHIFT = Date.now() - (BOOT + 86_400_000);
const nearBoot = () => Date.now() - SHIFT;
/** Two months later, running: every conversation is out of the 30 days. */
const later = () => Date.now() - SHIFT + 60 * 86_400_000;

const thirdConversation = () => {
  boot.chunks(mic, 300, 500);
  boot.region(mic, 400, 410);
  runEpisodePass(temp.db, { nowMs: boot.wallMs(500), fullScan: true });
  temp.db.client.exec("UPDATE episodes SET context = 'call'");
};

const secondConversation = () => {
  boot.chunks(mic, 120, 300);
  boot.region(mic, 200, 210);
  runEpisodePass(temp.db, { nowMs: boot.wallMs(300), fullScan: true });
  temp.db.client.exec("UPDATE episodes SET context = 'call'");
};
const checks = () => scalar(temp.db, "SELECT count(*) FROM journal_done_checks");
const doneRequests = (engine: FakeTextEngine) =>
  engine.requests.filter((request) => request.id.startsWith("journal-done-"));

describe("« Fait ? » in the analysis scheduler", () => {
  it("looks for pairs again when the user's voice read is replaced, the count unchanged", () => {
    temp.db.client.exec(
      `INSERT INTO people (id, name, is_self, created_at_ms, updated_at_ms) VALUES (1, 'Moi', 1, 1, 1);
       INSERT INTO voice_reads (person_id, embedder_version, vector, speech_ms, created_at_ms)
         VALUES (1, 'e1', zeroblob(1024), 1000, 1)`,
    );
    const before = doneSignature(temp.db, BOOT);
    // Reading again replaces the row, as storeVoiceRead does: the same count.
    temp.db.client.exec(
      `DELETE FROM voice_reads;
       INSERT INTO voice_reads (person_id, embedder_version, vector, speech_ms, created_at_ms)
         VALUES (1, 'e1', zeroblob(1024), 2000, 2)`,
    );
    expect(doneSignature(temp.db, BOOT)).not.toBe(before);
  });

  it("asks once whether a later conversation keeps an earlier promise, by the same person", async () => {
    secondConversation();
    const text = fakeTextEngine({ saysDone: true, doneAnswer: "same" });
    const { scheduler: running } = scheduled(fakeEngine(), text, fakeSignals(), { now: nearBoot });
    await running.recover();
    running.start();
    await waitUntil(() => checks() === 1, { label: "pair answered" });
    const request = doneRequests(text)[0];
    expect(request?.user).toContain("Pair 1:");
    expect(request?.user).not.toMatch(/\{P\d\}/u);
    expect(scalar(temp.db, "SELECT verdict FROM journal_done_checks")).toBe("same");
    // The same sides: never asked again.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(doneRequests(text)).toHaveLength(1);
  });

  it("reads « Fait ? » on commitments older than 30 days only for the user's sort", async () => {
    secondConversation();
    const claude = fakeTextEngine({ provider: true, saysDone: true, doneAnswer: "same" });
    const { scheduler: running, work } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => "claude",
      claude,
      // Two months later: both conversations are out of the 30 days.
      now: later,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 2, { label: "both written" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(doneRequests(claude)).toHaveLength(0);
    // The sort reads them, counts them, and is done once they are answered.
    work.setSweep("start");
    running.wake();
    await waitUntil(() => checks() === 1, { label: "pair answered for the sort" });
    await waitUntil(() => work.sweepStatus().state === "done", { label: "sort done" });
    expect(work.sweepStatus()).toMatchObject({ doneChecks: 0, briefs: 0 });
    // Finished, though its result still shows: a conversation after it reaches back no more.
    thirdConversation();
    running.wake();
    await waitUntil(() => published() === 3, { label: "a new conversation written" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(doneRequests(claude)).toHaveLength(1);
    // Nor after a restart.
    await running.stop(200);
    scheduler = null;
    const again = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => "claude",
      claude,
      now: later,
    });
    await again.scheduler.recover();
    again.scheduler.start();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(doneRequests(claude)).toHaveLength(1);
    expect(again.work.sweepStatus().state).toBe("done");
  });

  it("stays paused, with its last « Fait ? » waiting, when paused before it goes", async () => {
    secondConversation();
    const claude = fakeTextEngine({ provider: true, saysDone: true, doneAnswer: "same" });
    const generate = claude.generate.bind(claude);
    claude.generate = async (request, options) => {
      if (!request.id.startsWith("journal-done-")) return await generate(request, options);
      claude.requests.push(request);
      // It never answers: the pass is stopped from outside, before anything is kept.
      return await new Promise<never>((_, reject) =>
        options?.signal?.addEventListener(
          "abort",
          () => reject(new EngineError("cancelled", "stopped")),
          { once: true },
        ),
      );
    };
    const { scheduler: running, work } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => "claude",
      claude,
      now: later,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 2, { label: "both written" });
    work.setSweep("start");
    running.wake();
    await waitUntil(() => doneRequests(claude).length === 1, { label: "its last check" });
    await running.stop(200);
    scheduler = null;
    expect(checks()).toBe(0);
    expect(work.setSweep("pause")).toMatchObject({ state: "paused", doneChecks: 1 });
    expect(work.sweepStatus()).toMatchObject({ state: "paused", doneChecks: 1 });
  });

  it("stays paused when paused during its last « Fait ? », and answers it on resume", async () => {
    secondConversation();
    const claude = fakeTextEngine({ provider: true, saysDone: true, doneAnswer: "same" });
    const generate = claude.generate.bind(claude);
    let pause: (() => void) | null = null;
    claude.generate = async (request, options) => {
      if (request.id.startsWith("journal-done-")) {
        pause?.();
        pause = null;
      }
      return await generate(request, options);
    };
    const { scheduler: running, work } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => "claude",
      claude,
      now: later,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 2, { label: "both written" });
    pause = () => work.setSweep("pause");
    work.setSweep("start");
    running.wake();
    await waitUntil(() => doneRequests(claude).length === 1, { label: "its last check" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    // Its answer came after the pause: not kept, and « Reprendre » stays.
    expect(checks()).toBe(0);
    expect(work.sweepStatus()).toMatchObject({ state: "paused", doneChecks: 1 });
    work.setSweep("resume");
    running.wake();
    await waitUntil(() => checks() === 1, { label: "answered on resume" });
    await waitUntil(() => work.sweepStatus().state === "done", { label: "sort done" });
  });

  it("asks Claude what this Mac answered once it writes, with no new journal", async () => {
    secondConversation();
    let writer: JournalWriter = "device";
    const device = fakeTextEngine({ saysDone: true, doneAnswer: "same" });
    const claude = fakeTextEngine({ provider: true, saysDone: true, doneAnswer: "same" });
    const { scheduler: running } = scheduled(fakeEngine(), device, fakeSignals(), {
      writer: () => writer,
      claude,
      now: nearBoot,
    });
    await running.recover();
    running.start();
    await waitUntil(() => checks() === 1, { label: "answered by this Mac" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(scalar(temp.db, "SELECT by_provider FROM journal_done_checks")).toBe(0);
    // Claude becomes the writer: nothing new is published for « Fait ? », which asks it anyway.
    writer = "claude";
    running.wake();
    await waitUntil(() => doneRequests(claude).length === 1, { label: "asked of Claude" });
    await waitUntil(() => scalar(temp.db, "SELECT by_provider FROM journal_done_checks") === 1, {
      label: "Claude's answer kept",
    });
  });

  it("never takes a failed answer for a no, and stops after a few", async () => {
    secondConversation();
    const text = fakeTextEngine({ saysDone: true, doneAnswer: "broken" });
    const { scheduler: running } = scheduled(fakeEngine(), text, fakeSignals(), { now: nearBoot });
    await running.recover();
    running.start();
    await waitUntil(() => doneRequests(text).length === 3, { label: "asked three times" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(doneRequests(text)).toHaveLength(3);
    expect(checks()).toBe(0);
  });

  it("asks again once the user wrote their own words for the commitment", async () => {
    secondConversation();
    const text = fakeTextEngine({ saysDone: true, doneAnswer: "other" });
    const { scheduler: running } = scheduled(fakeEngine(), text, fakeSignals(), { now: nearBoot });
    await running.recover();
    running.start();
    await waitUntil(() => checks() === 1, { label: "pair answered" });
    const itemId = Number(
      scalar(
        temp.db,
        `SELECT i.id FROM journal_items i JOIN episodes e ON e.id = i.episode_id
         WHERE i.kind = 'commitment' ORDER BY e.started_at_ms LIMIT 1`,
      ),
    );
    setJournalMark(temp.db, { itemId, markId: null }, { text: "envoyer le devis signé" }, BOOT);
    running.wake();
    await waitUntil(() => doneRequests(text).length === 2, { label: "asked again" });
  });
});

describe("who writes the journal", () => {
  const day = { fromMs: BOOT - 3_600_000, toMs: BOOT + 3_600_000 * 4 };

  it("writes with the user's Claude, nothing loaded here, keeping what it says is promised", async () => {
    const text = fakeTextEngine();
    const claude = fakeTextEngine({ provider: true, check: { says: "will-do", when: "later" } });
    const { scheduler: running } = scheduled(fakeEngine(), text, fakeSignals(), {
      writer: () => "claude",
      claude,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 1, { label: "journal published" });
    expect(text.loads).toBe(0);
    expect(commitments()).toBe(1);
    expect(journalRequests(claude)).toHaveLength(2);
    expect(metrics()).toMatchObject({ writer: "claude", checked: 1, checkDropped: 0 });
  });

  it("writes on this Mac while Claude does not answer, and lets Claude write it again once it does", async () => {
    let failing = true;
    const claude = fakeTextEngine({
      provider: true,
      // A sign-in that expired inside the confinement (ADR 063): the request
      // goes to this Mac, never to Claude unconfined; the next start renews it.
      fail: () => (failing ? new EngineError("rejected", "refused", { reason: "sign-in" }) : null),
    });
    const { scheduler: running, work } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => "claude",
      claude,
    });
    await running.recover();
    running.start();
    // Claude did not answer: its pass is cancelled, never a failure, and this Mac writes meanwhile.
    await waitUntil(() => published() === 1, { label: "written by the Mac meanwhile" });
    // Its cancelled attempt went with the Mac's publication, as every older attempt does.
    expect(events).toContain("journal.claude-unavailable");
    expect(scalar(temp.db, "SELECT count(*) FROM journal_runs WHERE status = 'failed'")).toBe(0);
    expect(metrics()).toMatchObject({ writer: "claude", fallback: true });
    expect(work.claudePaused()).toBe(true);
    // Claude answers again (the user asking for the day asks it at once): it writes it again.
    failing = false;
    work.request(day);
    running.wake();
    await waitUntil(() => metrics().fallback === false, { label: "written again by Claude" });
    expect(published()).toBe(1);
  });

  it("lets Claude write again what this Mac wrote meanwhile at most a few an hour", () => {
    const now = 10 * 3_600_000;
    const full = Array.from(
      { length: FALLBACK_REWRITES_PER_HOUR },
      (_, index) => now - index * 1_000,
    );
    // Full: room again once the oldest is an hour old.
    expect(fallbackRoom(full, now)).toEqual({
      free: false,
      atMs: now - (FALLBACK_REWRITES_PER_HOUR - 1) * 1_000 + 3_600_000,
    });
    expect(fallbackRoom(full, now + 3_600_000).free).toBe(true);
    expect(fallbackRoom([], now)).toEqual({ free: true, atMs: now });
  });

  it("counts a rewrite when it sends, keeps the count across a restart, and says when room comes back", async () => {
    let failing = true;
    const claude = fakeTextEngine({
      provider: true,
      fail: () => (failing ? new EngineError("rejected", "refused", { reason: "http-401" }) : null),
    });
    const { scheduler: running } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => "claude",
      claude,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 1, { label: "written by the Mac meanwhile" });
    await running.stop(200);
    scheduler = null;
    failing = false;
    // Core started again: Claude answers, the Mac's journal is to write again.
    const { work } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => "claude",
      claude,
    });
    // Asking what comes next spends nothing, however often.
    for (let index = 0; index < FALLBACK_REWRITES_PER_HOUR + 5; index += 1) {
      expect(work.next()?.unit).toMatchObject({ rewrite: { of: "fallback" } });
    }
    expect(journalRewrites(temp.db, Date.now())).toEqual([]);
    expect(work.claudeRetryAt()).toBe(0);
    // A pass that sends counts once.
    const next = work.next();
    expect(await work.run(next!.engine, next!.unit, new AbortController().signal)).toBe(
      "published",
    );
    expect(journalRewrites(temp.db, Date.now())).toHaveLength(1);
    // The hour's cap, reached before a restart, holds after it; the scheduler is told when room comes back.
    const oldest = Date.now() - 60_000;
    temp.db.client.prepare("DELETE FROM settings WHERE key = 'journal.rewrites'").run();
    for (let index = 0; index < FALLBACK_REWRITES_PER_HOUR; index += 1) {
      noteJournalRewrite(temp.db, oldest + index);
    }
    // A journal of the Mac's again, waiting to be written again.
    temp.db.client
      .prepare(
        `UPDATE journal_runs SET metrics = json_set(metrics, '$.fallback', json('true'))
         WHERE status = 'published'`,
      )
      .run();
    const restarted = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => "claude",
      claude,
    }).work;
    // No journal to write again (a summary may come next).
    expect(restarted.next()?.unit.kind).not.toBe("journal");
    expect(restarted.claudeRetryAt()).toBe(oldest + 3_600_000);
  });

  it("sorts every commitment again with Claude when the user asks, pausing and resuming", async () => {
    let writer: JournalWriter = "device";
    const claude = fakeTextEngine({ provider: true });
    const { scheduler: running, work } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => writer,
      claude,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 1, { label: "written by the Mac" });
    // Only with Claude as the writer.
    expect(() => work.setSweep("start")).toThrow(SweepRefused);
    expect(work.sweepStatus()).toMatchObject({ state: "idle", total: 1, done: 0 });
    writer = "claude";
    expect(work.setSweep("pause").state).toBe("idle");
    // Paused at once: nothing goes to Claude, not even a summary of its conversations.
    work.setSweep("start");
    expect(work.setSweep("pause").state).toBe("paused");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(claude.requests).toHaveLength(0);
    work.setSweep("resume");
    running.wake();
    await waitUntil(() => metrics().writer === "claude", { label: "written again by Claude" });
    // Done once the summaries of its conversations are written too.
    await waitUntil(() => work.sweepStatus().state === "done", { label: "summaries written" });
    expect(work.sweepStatus()).toMatchObject({ total: 1, done: 1, briefs: 0 });
    expect(claude.requests.some((request) => request.id.includes("-brief-"))).toBe(true);
    expect(work.setSweep("end").state).toBe("idle");
  });

  it("stops the sort's pass when the user pauses it mid-pass, and finishes it on resume", async () => {
    let writer: JournalWriter = "device";
    const claude = fakeTextEngine({ provider: true });
    const generate = claude.generate.bind(claude);
    let pauseOnce: (() => void) | null = null;
    claude.generate = async (request, options) => {
      // The user pauses while Claude answers the first window.
      pauseOnce?.();
      pauseOnce = null;
      return await generate(request, options);
    };
    const { scheduler: running, work } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => writer,
      claude,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 1, { label: "written by the Mac" });
    writer = "claude";
    pauseOnce = () => work.setSweep("pause");
    work.setSweep("start");
    running.wake();
    await waitUntil(
      () =>
        scalar(temp.db, "SELECT count(*) FROM journal_runs WHERE error_code = 'sweep-paused'") ===
        1,
      { label: "the sort's pass stopped" },
    );
    // Its window went; its check did not, and nothing was published.
    expect(claude.requests).toHaveLength(1);
    expect(work.sweepStatus()).toMatchObject({ state: "paused", done: 0, failed: 0 });
    work.setSweep("resume");
    running.wake();
    await waitUntil(() => work.sweepStatus().state === "done", { label: "sorted on resume" });
    expect(work.sweepStatus()).toMatchObject({ total: 1, done: 1, failed: 0 });
  });

  it("holds the summaries of the sort's conversations when it is paused mid-request, and writes them on resume", async () => {
    let writer: JournalWriter = "device";
    const claude = fakeTextEngine({ provider: true });
    const generate = claude.generate.bind(claude);
    let pauseOnBrief: (() => void) | null = null;
    claude.generate = async (request, options) => {
      if (request.id.includes("-brief-")) {
        pauseOnBrief?.();
        pauseOnBrief = null;
      }
      return await generate(request, options);
    };
    const { scheduler: running, work } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => writer,
      claude,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 1, { label: "written by the Mac" });
    writer = "claude";
    pauseOnBrief = () => work.setSweep("pause");
    work.setSweep("start");
    running.wake();
    await waitUntil(() => work.sweepStatus().state === "paused" && metrics().writer === "claude", {
      label: "paused during its summary",
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    // The summary was neither saved nor given up: it still waits.
    expect(work.sweepStatus()).toMatchObject({ done: 1, briefs: 1 });
    work.setSweep("resume");
    running.wake();
    await waitUntil(() => work.sweepStatus().state === "done", {
      label: "summary written on resume",
    });
    expect(work.sweepStatus()).toMatchObject({ briefs: 0 });
  });

  it("leaves the summaries to Claude while it does not answer, and lets it write them on its return", async () => {
    let briefsFail = true;
    const device = fakeTextEngine();
    const claude = fakeTextEngine({ provider: true });
    const generate = claude.generate.bind(claude);
    claude.generate = async (request, options) => {
      if (briefsFail && request.id.includes("-brief-")) {
        claude.requests.push(request);
        throw new EngineError("rejected", "refused", { reason: "http-401" });
      }
      return await generate(request, options);
    };
    const { scheduler: running, work } = scheduled(fakeEngine(), device, fakeSignals(), {
      writer: () => "claude",
      claude,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 1 && work.claudePaused(), {
      label: "written by Claude, which then stops answering",
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    // This Mac writes no summary in Claude's place.
    expect(device.requests.filter((request) => request.id.includes("-brief-"))).toHaveLength(0);
    briefsFail = false;
    work.request(day);
    running.wake();
    await waitUntil(
      () =>
        scalar(
          temp.db,
          `SELECT count(*) FROM journal_items WHERE kind = 'commitment' AND brief_config LIKE '%|provider'`,
        ) === 1,
      { label: "summary by Claude on its return" },
    );
    expect(device.requests.filter((request) => request.id.includes("-brief-"))).toHaveLength(0);
  });

  it("keeps a 45-day-old conversation's summary for Claude through an outage, never written here", async () => {
    let writer: JournalWriter = "device";
    let briefsFail = false;
    const device = fakeTextEngine();
    const claude = fakeTextEngine({ provider: true });
    const generate = claude.generate.bind(claude);
    claude.generate = async (request, options) => {
      // Claude rewrites the conversation, then stops answering before its summary.
      if (briefsFail && request.id.includes("-brief-")) {
        claude.requests.push(request);
        throw new EngineError("rejected", "refused", { reason: "http-401" });
      }
      return await generate(request, options);
    };
    const { scheduler: running, work } = scheduled(fakeEngine(), device, fakeSignals(), {
      writer: () => writer,
      claude,
      // The conversation is 45 days old.
      now: () => BOOT + 45 * 86_400_000,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 1, { label: "written by the Mac" });
    await waitUntil(() => device.requests.some((request) => request.id.includes("-brief-")), {
      label: "the Mac's own summary",
    });
    writer = "claude";
    briefsFail = true;
    work.setSweep("start");
    running.wake();
    await waitUntil(() => work.claudePaused() && metrics().writer === "claude", {
      label: "rewritten by Claude, then Claude gone",
    });
    const deviceBriefs = device.requests.filter((request) => request.id.includes("-brief-")).length;
    await new Promise((resolve) => setTimeout(resolve, 200));
    // The Mac writes none of the sort's summaries meanwhile, and the sort still counts it.
    expect(device.requests.filter((request) => request.id.includes("-brief-"))).toHaveLength(
      deviceBriefs,
    );
    expect(work.sweepStatus()).toMatchObject({ state: "waiting", done: 1, briefs: 1 });
    // Claude is back: it writes the summary, however old the conversation.
    briefsFail = false;
    work.setSweep("resume");
    running.wake();
    await waitUntil(() => work.sweepStatus().state === "done", { label: "summary by Claude" });
    expect(work.sweepStatus()).toMatchObject({ briefs: 0 });
    expect(
      scalar(
        temp.db,
        `SELECT count(*) FROM journal_items i JOIN journal_runs r ON r.id = i.run_id
         WHERE r.status = 'published' AND i.kind = 'commitment' AND i.brief_config LIKE '%|provider'`,
      ),
    ).toBe(1);
  });

  it("counts as sorted only what Claude itself wrote again, and tells failures apart for « Réessayer »", async () => {
    let writer: JournalWriter = "device";
    let failing = false;
    const claude = fakeTextEngine({
      provider: true,
      fail: () => (failing ? new EngineError("invalid_output", "not the shape") : null),
    });
    const { scheduler: running, work } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => writer,
      claude,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 1, { label: "written by the Mac" });
    writer = "claude";
    work.setSweep("start");
    work.setSweep("pause");
    // The user goes back to this Mac and rewrites the day: written after the start, but not by Claude.
    writer = "device";
    const rewritten = Date.now();
    work.request(day, true);
    running.wake();
    await waitUntil(
      () =>
        Number(
          scalar(
            temp.db,
            `SELECT count(*) FROM journal_runs WHERE status = 'published' AND started_at_ms >= ${rewritten}`,
          ),
        ) === 1,
      { label: "rewritten by the Mac" },
    );
    expect(work.sweepStatus()).toMatchObject({ state: "paused", total: 1, done: 0 });
    // Claude again, failing every time: the conversation fails for the sort, apart from what is done.
    writer = "claude";
    failing = true;
    work.setSweep("resume");
    running.wake();
    await waitUntil(() => work.sweepStatus().state === "done", { label: "nothing left to try" });
    expect(work.sweepStatus()).toMatchObject({ total: 1, done: 0, failed: 1 });
    // « Réessayer »: tried again, and sorted this time.
    failing = false;
    expect(work.setSweep("retry")).toMatchObject({ state: "running", failed: 0 });
    running.wake();
    await waitUntil(() => work.sweepStatus().done === 1, { label: "sorted on retry" });
    expect(work.sweepStatus()).toMatchObject({ state: "done", total: 1, done: 1, failed: 0 });
  });

  it("sends nothing once the discussion is turned off while the CLI is still being found", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sondine-journal-revoke-"));
    try {
      // A CLI that leaves a mark if it is ever started.
      const mark = join(dir, "started");
      const cli = join(dir, "claude");
      writeFileSync(
        cli,
        `#!/bin/sh
touch "${mark}"
`,
      );
      chmodSync(cli, 0o755);
      let found: (located: { executable: string; env: Record<string, string> }) => void = () =>
        undefined;
      const claude = createClaudeTextEngine({
        locate: () =>
          new Promise((resolve) => {
            found = resolve;
          }),
        model: "sonnet",
        effort: null,
        workDirectory: dir,
      });
      let writer: JournalWriter = "device";
      const { scheduler: running } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
        writer: () => writer,
      });
      await running.recover();
      running.start();
      await waitUntil(() => published() === 1, { label: "written by the Mac" });
      await running.stop(200);
      scheduler = null;
      const keys = makeChatKeys(true);
      const { work } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
        writer: () => writer,
        claudeEngine: claude,
      });
      revokeWithChat(keys, work);
      writer = "claude";
      const unit = {
        kind: "journal" as const,
        episodeId: Number(scalar(temp.db, "SELECT id FROM episodes")),
        requested: true,
      };
      const pass = work.run(claude, unit, new AbortController().signal);
      // The discussion goes off while the login shell still looks for the CLI.
      await new Promise((resolve) => setTimeout(resolve, 20));
      writer = "device";
      keys.setEnabled(false);
      found({ executable: cli, env: { PATH: process.env["PATH"] ?? "" } });
      expect(await pass).toBe("cancelled");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(existsSync(mark)).toBe(false);
      expect(
        scalar(temp.db, "SELECT count(*) FROM journal_runs WHERE error_code = 'writer-changed'"),
      ).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sends nothing once the journal's provider is turned off while its CLI is found, another provider still on (ADR 063)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sondine-journal-revoke-two-"));
    try {
      const mark = join(dir, "started");
      const cli = join(dir, "claude");
      writeFileSync(cli, `#!/bin/sh\ntouch "${mark}"\n`);
      chmodSync(cli, 0o755);
      let found: (located: { executable: string; env: Record<string, string> }) => void = () =>
        undefined;
      const claude = createClaudeTextEngine({
        locate: () =>
          new Promise((resolve) => {
            found = resolve;
          }),
        model: "sonnet",
        effort: null,
        workDirectory: dir,
      });
      await writtenOnce();
      // The real switches: Claude and Codex on through the chat service, as Settings does.
      const keys = makeChatKeys(false);
      const ready = (id: "claude" | "codex"): AssistantProvider => ({
        id,
        name: id,
        lab: id === "codex",
        detect: async () => ({
          provider: id,
          name: id,
          state: "ready",
          executable: "/A/cli",
          version: "2.1.400",
          home: null,
          account: { email: "t@example.com", plan: null, kind: "personal" },
          models: [],
          problem: null,
        }),
        open: () => {
          throw new Error("no discussion here");
        },
      });
      const chat = makeChatService({
        db: temp.db,
        keys,
        providers: [ready("claude"), ready("codex")],
        relay: null,
        workDirectory: join(dir, "chat"),
        instructions: () => "",
      });
      await chat.setEnabled({ enabled: true, provider: "claude" });
      await chat.setEnabled({ enabled: true, provider: "codex" });
      const known = ["claude", "codex"];
      const { work } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
        writer: () => journalWriterOf(temp.db, known),
        provider: () => journalProviderOf(temp.db, known) ?? "claude",
        claudeEngine: claude,
      });
      revokeWithChat(keys, work);
      expect(work.seat()).toMatchObject({ writer: "claude", provider: "claude" });
      const unit = { kind: "journal" as const, episodeId: seededEpisode(), requested: true };
      const pass = work.run(claude, unit, new AbortController().signal);
      await new Promise((resolve) => setTimeout(resolve, 20));
      // Claude off, as Settings turns it off; Codex still on, the keys too.
      await chat.setEnabled({ enabled: false, provider: "claude" });
      expect(keys.enabled()).toBe(true);
      await chat.close();
      found({ executable: cli, env: { PATH: process.env["PATH"] ?? "" } });
      expect(await pass).toBe("cancelled");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(existsSync(mark)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sends nothing more to the provider the journal left mid-pass, the writer still an AI (ADR 063)", async () => {
    await writtenOnce();
    let provider = "claude";
    const claude = fakeTextEngine({ provider: true });
    const generate = claude.generate.bind(claude);
    claude.generate = async (request, options) => {
      // The user chooses Codex for the journal while Claude writes the first window.
      provider = "codex";
      return await generate(request, options);
    };
    const { work } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => "claude",
      provider: () => provider,
      claude,
    });
    const unit = { kind: "journal" as const, episodeId: seededEpisode(), requested: true };
    expect(await work.run(claude, unit, new AbortController().signal)).toBe("cancelled");
    // Claude's window was answered; neither its check nor a publication followed.
    expect(claude.requests).toHaveLength(1);
    expect(published()).toBe(1);
  });

  it("checks a pass's commitments with the engine that wrote its windows, another one asked for meanwhile (ADR 063)", async () => {
    await writtenOnce();
    const first = fakeTextEngine({ provider: true });
    const second = fakeTextEngine({ provider: true });
    let now: FakeTextEngine = first;
    const generate = first.generate.bind(first);
    first.generate = async (request, options) => {
      // Another model chosen for the journal while the first writes: a new engine.
      now = second;
      return await generate(request, options);
    };
    const { work } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => "claude",
      provider: () => "claude",
      claudeNow: () => now,
    });
    const unit = { kind: "journal" as const, episodeId: seededEpisode(), requested: true };
    await work.run(first, unit, new AbortController().signal);
    // The window and its check both went to the first; the second was never asked.
    expect(first.requests.length).toBeGreaterThan(1);
    expect(second.requests).toHaveLength(0);
  });

  it("sends nothing more to Claude once the user went back to this Mac mid-pass", async () => {
    let writer: JournalWriter = "claude";
    const claude = fakeTextEngine({ provider: true });
    const generate = claude.generate.bind(claude);
    claude.generate = async (request, options) => {
      // The user chooses « Ce Mac » while Claude writes the first window.
      writer = "device";
      return await generate(request, options);
    };
    const { scheduler: running } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => writer,
      claude,
    });
    await running.recover();
    running.start();
    // The Mac writes it once Claude's pass stopped: its publication replaces the cancelled one.
    await waitUntil(() => published() === 1, { label: "written by the Mac" });
    expect(metrics()).toMatchObject({ writer: "device" });
    // Claude's window was answered; the check never went out.
    expect(claude.requests).toHaveLength(1);
  });

  it("sends nothing more to Claude once the user turned the journal off mid-pass", async () => {
    let enabled = true;
    const claude = fakeTextEngine({ provider: true });
    const generate = claude.generate.bind(claude);
    claude.generate = async (request, options) => {
      enabled = false;
      return await generate(request, options);
    };
    const { scheduler: running } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => "claude",
      claude,
      enabled: () => enabled,
    });
    await running.recover();
    running.start();
    await waitUntil(
      () =>
        scalar(temp.db, "SELECT count(*) FROM journal_runs WHERE error_code = 'writer-changed'") ===
        1,
      { label: "pass cancelled" },
    );
    expect(claude.requests).toHaveLength(1);
    expect(published()).toBe(0);
  });

  it("never sends to an engine the user left between its choice and its pass", async () => {
    let writer: JournalWriter = "device";
    const claude = fakeTextEngine({ provider: true });
    const { scheduler: running, work } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => writer,
      claude,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 1, { label: "journal published" });
    await running.stop(200);
    scheduler = null;
    const unit = {
      kind: "journal" as const,
      episodeId: Number(scalar(temp.db, "SELECT id FROM episodes")),
      requested: true,
    };
    // Claude was chosen, then « Ce Mac » again before the pass began.
    writer = "device";
    expect(await work.run(claude, unit, new AbortController().signal)).toBe("discarded");
    expect(claude.requests).toHaveLength(0);
  });

  it("keeps what is written when the writer changes, and writes a day again on request", async () => {
    let writer: JournalWriter = "device";
    const claude = fakeTextEngine({ provider: true });
    const { scheduler: running, work } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      writer: () => writer,
      claude,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 1, { label: "journal published" });
    await running.stop(200);
    scheduler = null;
    writer = "claude";
    // The journal stays as written; only its recent briefs are asked of the new writer.
    expect(work.next()?.unit.kind ?? null).not.toBe("journal");
    work.request(day, true);
    expect(work.next()).toEqual({
      unit: {
        kind: "journal",
        episodeId: Number(scalar(temp.db, "SELECT id FROM episodes")),
        requested: true,
      },
      engine: claude,
    });
  });
});

// The Vocabulary's reading of names (ADR 046): the journal's model on this
// Mac, under the same admission, before the journal reads the episode.
describe("the Vocabulary in the analysis scheduler", () => {
  const segmentText = () => String(scalar(temp.db, "SELECT group_concat(text, '|') FROM segments"));

  it("asks the model about a word that looks like one of the list, and spells it so before the journal", async () => {
    addVocabularyWord(temp.db, { word: "Sandine", note: "une app", nowMs: boot.wallMs(0) });
    const text = fakeTextEngine();
    const { scheduler: running } = scheduled(fakeEngine(), text);
    await running.recover();
    running.start();
    await waitUntil(() => published() === 1, { label: "journal published" });
    expect(text.requests[0]?.id).toMatch(/^vocabulary-/u);
    expect(text.requests[1]?.user).toContain("Sandine");
    expect(segmentText()).toContain("Bonjour Sandine");
    expect(scalar(temp.db, "SELECT original_text FROM segments")).toBe("Bonjour Sondine");
    expect(scalar(temp.db, "SELECT status FROM vocabulary_passes")).toBe("done");
    expect(scalar(temp.db, "SELECT corrected FROM vocabulary_passes")).toBe(1);
    // Asked once: the journal is current and nothing more goes to the model.
    await running.stop(200);
    scheduler = null;
    expect(journalRequests(text)).toHaveLength(2);
  });

  it("keeps the word as written when the model says so, and asks nothing for an episode without one", async () => {
    addVocabularyWord(temp.db, { word: "Sandine", note: null, nowMs: boot.wallMs(0) });
    const text = fakeTextEngine({ vocabulary: "as_written" });
    const { scheduler: running } = scheduled(fakeEngine(), text);
    await running.recover();
    running.start();
    await waitUntil(() => published() === 1, { label: "journal published" });
    expect(segmentText()).not.toContain("Sandine");
    expect(scalar(temp.db, "SELECT verdict FROM vocabulary_checks")).toBe("as_written");
  });

  it("never sends a word to the user's Claude: the model on this Mac only", async () => {
    addVocabularyWord(temp.db, { word: "Sandine", note: null, nowMs: boot.wallMs(0) });
    const claude = fakeTextEngine({ provider: true });
    const device = fakeTextEngine();
    const { scheduler: running } = scheduled(fakeEngine(), device, fakeSignals(), {
      writer: () => "claude",
      claude,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 1, { label: "journal published" });
    expect(device.requests.map((request) => request.id)).toEqual([
      expect.stringMatching(/^vocabulary-/u),
    ]);
    expect(claude.requests.some((request) => request.id.startsWith("vocabulary-"))).toBe(false);
  });

  it("without the model, spells the recent transcripts by sound when a name joins the list", async () => {
    const { scheduler: running } = scheduled(fakeEngine(), fakeTextEngine(), fakeSignals(), {
      device: () => null,
      enabled: () => false,
    });
    await running.recover();
    running.start();
    await waitUntil(() => events.includes("analysis.published"), { label: "transcribed" });
    expect(segmentText()).toContain("Bonjour Sondine");
    addVocabularyWord(temp.db, { word: "Sondinne", note: null, nowMs: boot.wallMs(0) });
    await waitUntil(() => segmentText().includes("Bonjour Sondinne"), { label: "spelled" });
    expect(scalar(temp.db, "SELECT original_text FROM segments")).toBe("Bonjour Sondine");
  });
});

describe("the journal beside traces in lots (DiCoW, ADR 067)", () => {
  /** The app's: how long after a conversation the traces may go. */
  const RESIDENCY_MS = 90_000;
  /** Closed traces (1 s of speech) 100 s apart after the seeded moment, each with its job. */
  function traces(count: number): void {
    boot.chunks(mic, 120, 300 + count * 100);
    for (let index = 0; index < count; index += 1) {
      boot.region(mic, 200 + index * 100, 201 + index * 100);
    }
    runEpisodePass(temp.db, { nowMs: boot.wallMs(300 + count * 100), fullScan: true });
  }
  const queuedTraces = () =>
    Number(scalar(temp.db, "SELECT count(*) FROM jobs WHERE state = 'queued' AND priority = 50"));
  /** DiCoW's terms on the fake engine; `whileRunning` sees each request's number. */
  function inLots(whileRunning: (request: number) => void = () => undefined): FakeEngine {
    let requests = 0;
    const base = fakeEngine({
      whileRunning: () => {
        requests += 1;
        whileRunning(requests);
      },
    });
    return {
      ...base,
      resources: { ...base.resources, automaticStart: "in-use", tracesWhenWarm: false },
    };
  }

  it("writes the journal while a lot of traces waits for a call to end", async () => {
    traces(TRACE_BATCH);
    let busy: Busy = null;
    // The call begins while the moment is transcribed: every trace then waits for its end.
    const asr = inLots((request) => {
      if (request === 1) busy = "call";
    });
    const signals = fakeSignals({ idleSeconds: 300 });
    const { scheduler: running } = scheduled(asr, fakeTextEngine(), signals, {
      busy: () => busy,
    });
    await running.recover();
    running.start();
    await waitUntil(() => published() === 1, { label: "the journal written during the call" });
    expect(queuedTraces()).toBe(TRACE_BATCH);
  });

  it("writes the journal before the traces when both may go", async () => {
    traces(3);
    let writtenAtFirstTrace: number | null = null;
    const asr = inLots((request) => {
      if (request === 2) writtenAtFirstTrace = published();
    });
    const { scheduler: running } = scheduled(
      asr,
      fakeTextEngine(),
      fakeSignals({ idleSeconds: 300 }),
      { idleUnloadMs: RESIDENCY_MS },
    );
    await running.recover();
    running.start();
    await waitUntil(() => queuedTraces() === 0, { label: "the traces done" });
    expect(writtenAtFirstTrace).toBe(1);
  });

  it("lets the traces follow a journal longer than the residency", async () => {
    traces(3);
    let ahead = 0;
    // Each request of the journal takes twice the residency.
    const text = fakeTextEngine({ whileRunning: () => (ahead += 2 * RESIDENCY_MS) });
    const { scheduler: running } = scheduled(inLots(), text, fakeSignals({ idleSeconds: 300 }), {
      idleUnloadMs: RESIDENCY_MS,
      clock: () => Date.now() + ahead,
    });
    await running.recover();
    running.start();
    await waitUntil(() => queuedTraces() === 0, { label: "the traces done after the journal" });
    expect(published()).toBe(1);
  });

  it("lets the traces go while the journal waits for idle", async () => {
    traces(3);
    const asr = inLots();
    const { scheduler: running } = scheduled(
      asr,
      fakeTextEngine(),
      fakeSignals({ idleSeconds: 0 }),
      { idleUnloadMs: RESIDENCY_MS },
    );
    await running.recover();
    running.start();
    await waitUntil(() => queuedTraces() === 0, { label: "the traces done while the Mac is used" });
    expect(published()).toBe(0);
    expect(events).toContain("journal.waiting");
  });
});
