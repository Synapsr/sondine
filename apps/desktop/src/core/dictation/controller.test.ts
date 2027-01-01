import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildVocabulary } from "@sondine/core";
import {
  DEFAULT_DICTATION_SETTINGS,
  parseDictationSettings,
  type DictationSettings,
  type SondineDictationInput,
  type SondineDictationMark,
} from "@sondine/db";
import {
  PARAKEET_CAPABILITIES,
  PARAKEET_ULTRA_MANIFEST,
  PARAKEET_RESOURCES,
  PARAKEET_V3_MANIFEST,
  type AsrEngine,
} from "@sondine/engines";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DictationToMain } from "../../shared/core-messages";
import { DictationController, HelperLate, readSamples, type PausedDictation } from "./controller";
import { synthetic } from "./synthetic-audio";

const OTHER = "0a1b2c3d-0000-4000-8000-000000000001";
const ID = "6f1d6c1e-2f6b-4d61-9d0e-5c3a0f2b1a10";
const THIRD = "0a1b2c3d-0000-4000-8000-000000000003";
const NOTES = "com.apple.Notes";
const MAIL = "com.apple.mail";

function engine(text: string): AsrEngine {
  return {
    manifest: PARAKEET_ULTRA_MANIFEST,
    capabilities: PARAKEET_CAPABILITIES,
    resources: PARAKEET_RESOURCES,
    state: () => "ready",
    pid: () => undefined,
    load: async () => ({ loadMs: 0 }),
    unload: async () => undefined,
    transcribe: async (request) => ({
      requestId: request.id,
      text,
      stop: "complete",
      segments: [],
      languages: [],
      provenance: {
        engineId: "fake",
        engineVersion: "1",
        runtime: "test",
        adapterClass: "product",
        modelSha256: "0",
        config: {},
      },
      metrics: { audioMs: 0, computeMs: 0 },
    }),
  };
}

/** An engine whose answers wait until the test releases them. */
function held(text: string) {
  let release = () => undefined as void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const base = engine(text);
  return {
    engine: {
      ...base,
      transcribe: async (...args: Parameters<AsrEngine["transcribe"]>) => {
        await gate;
        return base.transcribe(...args);
      },
    } satisfies AsrEngine,
    release: () => release(),
  };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sondine-dictate-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup(
  overrides: Partial<DictationSettings> = {},
  text = " Dis à Théo que le pr part. ",
  deps: Partial<ConstructorParameters<typeof DictationController>[0]> = {},
) {
  let settings: DictationSettings = { ...DEFAULT_DICTATION_SETTINGS, enabled: true, ...overrides };
  const posted: DictationToMain[] = [];
  const recorded: SondineDictationInput[] = [];
  const marks: SondineDictationMark[] = [];
  /** What a pause kept: its file's samples, read when it was handed over. */
  const keptPaused: (PausedDictation & { readonly audio: Int16Array })[] = [];
  const helper: string[] = [];
  const audio = synthetic([
    ["speech", 1_500],
    ["silence", 300],
  ]);
  const controller = new DictationController({
    dataDir: dir,
    settings: () => settings,
    saveSettings: (next) => {
      settings = parseDictationSettings(next);
      return settings;
    },
    post: (message) => posted.push(message),
    helper: {
      start: async (id, path) => {
        helper.push(`start ${id}`);
        const bytes = Buffer.alloc(audio.length * 2);
        audio.forEach((value, i) => bytes.writeInt16LE(value, i * 2));
        writeFileSync(path, bytes);
      },
      stop: async (id) => {
        helper.push(`stop ${id}`);
      },
      cancel: async (id) => {
        helper.push(`cancel ${id}`);
      },
    },
    engineFor: () => engine(text),
    models: () => [
      {
        artifactId: "parakeet-ultra-f16",
        runtime: "speech.cpp",
        available: true,
        languages: ["fr", "en"],
        detectsLanguage: true,
        waitMs: 160,
        highlight: "hears-language",
        retired: false,
      },
    ],
    vocabulary: () => buildVocabulary({ names: ["Téo"], corrections: [] }),
    record: (input) => recorded.push(input),
    mark: (mark) => marks.push(mark),
    paused: () => false,
    keepPaused: (input) =>
      keptPaused.push({ ...input, audio: readSamples(input.path, 0, input.samples) }),
    isKept: (uid) => recorded.some((entry) => entry.uid === uid),
    episodeAudio: () => audio,
    ...deps,
  });
  return { controller, posted, recorded, marks, keptPaused, helper, audio };
}

/** The shared worker: on v3 until Ultra is there, whatever the setting says. */
function worker(overrides: Partial<DictationSettings> = {}) {
  const at = { manifest: PARAKEET_V3_MANIFEST };
  const base = engine("Bonjour.");
  const shared: AsrEngine = {
    ...base,
    get manifest() {
      return at.manifest;
    },
  };
  const logs: { event: string; model: unknown }[] = [];
  const made = setup(overrides, "", {
    engineFor: () => shared,
    log: (event, fields) => logs.push({ event, model: fields["model"] }),
  });
  return { ...made, at, logs };
}

async function dictate(
  controller: DictationController,
  audio: Int16Array,
  meanwhile = () => undefined as void,
) {
  await controller.start(ID);
  controller.started(ID, false);
  controller.progress(ID, audio.length, 0.5);
  meanwhile();
  await controller.stop(ID);
  await controller.stopped(ID, audio.length, true, "stop");
  controller.delivered(ID, "pasted", NOTES);
}

describe("DictationController", () => {
  it("delivers the text with the user's spellings, then records it", async () => {
    const { controller, posted, recorded, helper, audio } = setup();
    await controller.start(ID);
    controller.started(ID, false);
    controller.progress(ID, audio.length, 0.5);
    await controller.stop(ID);
    await controller.stopped(ID, audio.length, true, "stop");
    expect(helper).toEqual([`start ${ID}`, `stop ${ID}`]);
    const deliver = posted.find((message) => message.kind === "deliver");
    expect(deliver).toEqual({
      kind: "deliver",
      id: ID,
      text: "Dis à Téo que le pr part.",
      output: "paste",
    });
    expect(existsSync(join(dir, "run", "dictation", `${ID}.pcm`))).toBe(false);
    controller.delivered(ID, "pasted", "com.apple.TextEdit");
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      uid: ID,
      appBundleId: "com.apple.TextEdit",
      outcome: "pasted",
    });
    expect(controller.status().hasLast).toBe(true);
  });

  it("lists a retired model only to whoever dictates with it", () => {
    const model = (artifactId: string, retired: boolean) => ({
      artifactId,
      runtime: "transcribe.cpp" as const,
      available: true,
      languages: ["fr", "en"],
      detectsLanguage: false,
      waitMs: 400,
      highlight: "fewest-errors" as const,
      retired,
    });
    const models = () => [model("cohere-2", false), model("cohere-1", true)];
    const ids = (controller: DictationController) =>
      controller.status().models.map((entry) => entry.artifactId);
    expect(ids(setup({ model: "cohere-2" }, "", { models }).controller)).toEqual(["cohere-2"]);
    const chosen = setup({ model: "cohere-1" }, "", { models }).controller;
    expect(ids(chosen)).toEqual(["cohere-2", "cohere-1"]);
    expect(chosen.status().models[1]).not.toHaveProperty("retired");
  });

  it("keeps nothing of a dictation a zone's hold made private", async () => {
    const { controller, recorded, marks, keptPaused, audio } = setup();
    await controller.start(ID);
    controller.started(ID, true);
    await controller.stopped(ID, audio.length, true, "stop");
    controller.delivered(ID, "pasted", null);
    expect(recorded).toHaveLength(0);
    expect(marks).toHaveLength(0);
    expect(keptPaused).toHaveLength(0);
  });

  it("keeps a dictation made during a pause, its text and its audio, then where it went", async () => {
    const { controller, posted, recorded, marks, keptPaused, audio } = setup({}, undefined, {
      paused: () => true,
    });
    await controller.start(ID);
    controller.started(ID, true);
    controller.progress(ID, audio.length, 0.5, true, true);
    await controller.stop(ID);
    await controller.stopped(ID, audio.length, true, "stop", true);
    // Kept at its end, before its file goes: all of it, and its text at once.
    expect(keptPaused).toHaveLength(1);
    expect(keptPaused[0]).toMatchObject({ uid: ID, samples: audio.length, cancelled: false });
    expect(keptPaused[0]?.audio).toEqual(audio);
    expect(recorded).toEqual([
      expect.objectContaining({ uid: ID, text: "Dis à Téo que le pr part.", outcome: "none" }),
    ]);
    expect(posted).toContainEqual(expect.objectContaining({ kind: "deliver", id: ID }));
    expect(existsSync(join(dir, "run", "dictation", `${ID}.pcm`))).toBe(false);
    // Pasted: its row says how, its mark where.
    controller.delivered(ID, "pasted", "com.apple.Notes");
    expect(recorded.at(-1)).toMatchObject({ uid: ID, outcome: "pasted" });
    expect(marks).toEqual([
      expect.objectContaining({ uid: ID, paused: true, appBundleId: "com.apple.Notes" }),
    ]);
    expect(controller.status().hasLast).toBe(true);
  });

  it("keeps nothing of a dictation a zone's hold touched during a pause", async () => {
    const { controller, recorded, marks, keptPaused, audio } = setup({}, undefined, {
      paused: () => true,
    });
    await controller.start(ID);
    // Held from its start: never kept.
    controller.started(ID, true, true);
    await controller.stopped(ID, audio.length, true, "stop", true, true);
    controller.delivered(ID, "pasted", null);
    // A hold that came during it, said by a progress: never kept either.
    await controller.start(OTHER);
    controller.started(OTHER, true, false);
    controller.progress(OTHER, audio.length, 0.5, true, true, true);
    await controller.cancel(OTHER, "escape");
    expect(recorded).toEqual([]);
    expect(marks).toEqual([]);
    expect(keptPaused).toEqual([]);
  });

  it("keeps nothing of a cancelled dictation whose time is forgotten before its text is made", async () => {
    let release = () => undefined as void;
    const helperGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { controller, recorded, marks } = setup({}, undefined, {
      helper: {
        start: async (_id, path) => writeFileSync(path, Buffer.alloc(32_000)),
        stop: async () => undefined,
        cancel: async () => helperGate,
      },
    });
    await controller.start(ID);
    controller.started(ID, false);
    controller.progress(ID, 16_000, 0.5, false, true);
    const cancelling = controller.cancel(ID, "escape");
    // « Effacer les N dernières minutes » while the helper closes the file.
    controller.forget(0, Date.now() + 1_000);
    release();
    await cancelling;
    expect(recorded).toEqual([]);
    expect(marks).toEqual([]);
  });

  it("keeps a dictation cancelled after speech was heard, marked, and never pastes it", async () => {
    const { controller, posted, recorded, marks, keptPaused, audio } = setup();
    await controller.start(ID);
    controller.started(ID, false);
    controller.progress(ID, audio.length, 0.5, false, true);
    await controller.cancel(ID, "escape");
    expect(posted.some((message) => message.kind === "deliver")).toBe(false);
    expect(recorded).toEqual([
      expect.objectContaining({ uid: ID, text: "Dis à Téo que le pr part.", outcome: "none" }),
    ]);
    expect(marks).toEqual([expect.objectContaining({ uid: ID, cancelled: true, paused: false })]);
    expect(keptPaused).toHaveLength(0);
    expect(existsSync(join(dir, "run", "dictation", `${ID}.pcm`))).toBe(false);
    // « Recoller » is for what was pasted.
    expect(controller.pasteLast()).toEqual({ text: null });
  });

  it("keeps a dictation cancelled during a pause with its audio, and nothing of a silent or deleted one", async () => {
    const paused = setup({}, undefined, { paused: () => true });
    await paused.controller.start(ID);
    paused.controller.started(ID, true);
    paused.controller.progress(ID, paused.audio.length, 0.5, true, true);
    await paused.controller.cancel(ID, "escape");
    expect(paused.keptPaused).toEqual([
      expect.objectContaining({ uid: ID, cancelled: true, samples: paused.audio.length }),
    ]);
    expect(paused.recorded).toEqual([expect.objectContaining({ uid: ID, outcome: "none" })]);
    // Nothing heard, a tap, a deletion: nothing kept.
    const { controller, recorded, marks } = setup();
    for (const [reason, speech] of [
      ["escape", false],
      ["short", true],
      [undefined, true],
    ] as const) {
      await controller.start(ID);
      controller.started(ID, false);
      controller.progress(ID, 16_000, 0.5, false, speech);
      await controller.cancel(ID, reason);
    }
    expect(recorded).toEqual([]);
    expect(marks).toEqual([]);
  });

  it("says nothing was heard, and that a microphone is missing", async () => {
    const { controller, posted } = setup();
    await controller.start(ID);
    await controller.stopped(ID, 0, false, "stop");
    expect(posted).toContainEqual({ kind: "flash", id: ID, flash: "nothing-heard" });
    await controller.start(ID);
    await controller.stopped(ID, 0, false, "no-microphone");
    expect(posted).toContainEqual({ kind: "flash", id: ID, flash: "no-microphone" });
  });

  it("starts nothing while off, and cancels without delivering", async () => {
    const off = setup({ enabled: false });
    await off.controller.start(ID);
    expect(off.helper).toEqual([]);
    const { controller, posted, helper } = setup();
    await controller.start(ID);
    await controller.cancel(ID);
    expect(helper).toEqual([`start ${ID}`, `cancel ${ID}`]);
    expect(posted.some((message) => message.kind === "deliver")).toBe(false);
  });

  it("says nothing of a cancel: ⎋ held, a tap, or the helper gone", async () => {
    const { controller, posted } = setup();
    // ⎋, a tap, or the helper gone: meant, or no capsule left to say it in.
    for (const reason of ["escape", "short", "helper-gone"] as const) {
      await controller.start(ID);
      await controller.cancel(ID, reason);
      expect(posted.at(-1)).toEqual({ kind: "indicator", id: ID, phase: "hidden" });
    }
  });

  it("redoes a dictation from its audio and copies the text", async () => {
    const { controller, posted } = setup({}, "Bonjour.");
    expect(await controller.redo(7, undefined)).toEqual({ text: "Bonjour." });
    expect(posted.at(-1)).toMatchObject({ kind: "deliver", text: "Bonjour.", output: "copy" });
  });

  it("redoes one dictation of several in its episode, with another model, from its own audio", async () => {
    const asked: { episodeId: number; part: unknown }[] = [];
    const used: string[] = [];
    const { controller } = setup({}, "", {
      engineFor: (model) => {
        used.push(model);
        return engine(model === "cohere-2" ? "Bonjour, Camille." : "Bonjour Camille");
      },
      episodeAudio: (episodeId, part) => {
        asked.push({ episodeId, part });
        return synthetic([["speech", 1_500]]);
      },
    });
    const part = { fromMs: 1_000, toMs: 3_000 };
    expect(await controller.redo(7, "cohere-2", part)).toEqual({ text: "Bonjour, Camille." });
    expect(used).toEqual(["cohere-2"]);
    expect(asked).toEqual([{ episodeId: 7, part }]);
  });

  describe("the model that wrote, on Parakeet's shared worker (ADR 019)", () => {
    it("records v3 while v3 writes, though the setting says Ultra", async () => {
      const { controller, recorded, logs, audio } = worker();
      await dictate(controller, audio);
      expect(recorded.map((entry) => entry.model)).toEqual(["parakeet-tdt-0.6b-v3-f16"]);
      expect(logs.find((entry) => entry.event === "dictation.done")?.model).toBe(
        "parakeet-tdt-0.6b-v3-f16",
      );
      await controller.redo(7, undefined);
      expect(logs.find((entry) => entry.event === "dictation.redone")?.model).toBe(
        "parakeet-tdt-0.6b-v3-f16",
      );
    });

    it("records Ultra once the worker changed model during the dictation", async () => {
      const { controller, recorded, logs, at, audio } = worker();
      await dictate(controller, audio, () => {
        at.manifest = PARAKEET_ULTRA_MANIFEST;
      });
      expect(recorded.map((entry) => entry.model)).toEqual(["parakeet-ultra-f16"]);
      expect(logs.find((entry) => entry.event === "dictation.done")?.model).toBe(
        "parakeet-ultra-f16",
      );
    });

    it("records the model chosen when it is not Parakeet", async () => {
      const { controller, recorded, audio } = worker({ model: "cohere" });
      await dictate(controller, audio);
      expect(recorded.map((entry) => entry.model)).toEqual(["cohere"]);
    });
  });

  it("tells main its settings, and pastes the last text again", async () => {
    const { controller, posted, audio } = setup();
    controller.announce();
    expect(posted.at(-1)).toMatchObject({
      kind: "config",
      enabled: true,
      mode: "hold-or-double-tap",
    });
    expect(controller.pasteLast()).toEqual({ text: null });
    await controller.start(ID);
    await controller.stopped(ID, audio.length, true, "stop");
    expect(controller.pasteLast().text).toBe("Dis à Téo que le pr part.");
  });
});

describe("readSamples", () => {
  it("keeps nothing once a pause began during the dictation, whatever the end says", async () => {
    const { controller, recorded, audio } = setup();
    await controller.start(ID);
    controller.started(ID, false);
    // The user paused while speaking: private for good from there.
    controller.progress(ID, audio.length / 2, 0.5, true);
    controller.progress(ID, audio.length, 0.5, false);
    await controller.stop(ID);
    await controller.stopped(ID, audio.length, true, "stop", false);
    controller.delivered(ID, "pasted", null);
    expect(recorded).toEqual([]);
  });

  it("sweeps the files a dictation left when core stopped, and cancels one it does not know", async () => {
    const left = join(dir, "run", "dictation", "0a1b2c3d-0000-4000-8000-000000000000.pcm");
    mkdirSync(join(dir, "run", "dictation"), { recursive: true });
    writeFileSync(left, Buffer.alloc(32));
    const { controller, helper } = setup();
    expect(existsSync(left)).toBe(false);
    // The helper still records a dictation of the core that died.
    controller.started(OTHER, false);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(helper).toContain(`cancel ${OTHER}`);
  });

  it("pastes again nothing that was deleted since, and forgets a range", async () => {
    const { controller, recorded, audio } = setup();
    await controller.start(ID);
    controller.started(ID, false);
    await controller.stop(ID);
    await controller.stopped(ID, audio.length, true, "stop", false);
    controller.delivered(ID, "pasted", null);
    expect(controller.pasteLast().text).not.toBeNull();
    // The user deleted the episode: its kept text went with it.
    recorded.length = 0;
    expect(controller.pasteLast().text).toBeNull();
    expect(controller.status().hasLast).toBe(false);
  });

  it("stops at the longest dictation, delivers what was said and says why", async () => {
    const { controller, posted, audio } = setup();
    await controller.start(ID);
    controller.started(ID, false);
    await controller.stopped(ID, audio.length, true, "limit", false);
    expect(posted.some((message) => message.kind === "deliver")).toBe(true);
    expect(posted.at(-1)).toMatchObject({ kind: "flash", id: ID, flash: "limit" });
  });

  it("lets go of the engine that told the language, with the dictation's own", async () => {
    const unloaded: string[] = [];
    const tracked = (name: string, said: string): AsrEngine => ({
      ...engine(said),
      unload: async () => {
        unloaded.push(name);
      },
    });
    const parakeet = tracked("parakeet", "Bonjour, je voudrais dicter un message pour demain.");
    const cohere = tracked("cohere", "Bonjour.");
    const { controller, audio } = setup({ model: "cohere", language: "auto" }, "", {
      engineFor: (model) => (model === "cohere" ? cohere : parakeet),
      models: () => [
        {
          artifactId: "parakeet",
          runtime: "speech.cpp",
          available: true,
          languages: ["fr", "en"],
          detectsLanguage: true,
          waitMs: 160,
          highlight: "hears-language",
          retired: false,
        },
        {
          artifactId: "cohere",
          runtime: "transcribe.cpp",
          available: true,
          languages: ["fr", "en"],
          detectsLanguage: false,
          waitMs: 400,
          highlight: "fewest-errors",
          retired: false,
        },
      ],
    });
    await controller.start(ID);
    controller.started(ID, false);
    await controller.stopped(ID, audio.length, true, "stop", false);
    await controller.close();
    expect(unloaded.toSorted()).toEqual(["cohere", "parakeet"]);
  });

  it("keeps nothing of a dictation whose time was forgotten while it was transcribed", async () => {
    const slow = held("Le code de la porte.");
    const { controller, posted, recorded, audio } = setup({}, "", { engineFor: () => slow.engine });
    await controller.start(ID);
    controller.started(ID, false);
    const finishing = controller.stopped(ID, audio.length, true, "stop", false);
    // The user forgets the last minutes while the release's transcription runs.
    controller.forget(0, Date.now() + 60_000);
    slow.release();
    await finishing;
    expect(posted.some((message) => message.kind === "deliver")).toBe(false);
    controller.delivered(ID, "pasted", null);
    expect(recorded).toEqual([]);
    expect(controller.pasteLast().text).toBeNull();
  });

  it("cancels a dictation still being transcribed: nothing is pasted", async () => {
    const slow = held("Bonjour.");
    const { controller, posted, audio } = setup({}, "", { engineFor: () => slow.engine });
    await controller.start(ID);
    controller.started(ID, false);
    const finishing = controller.stopped(ID, audio.length, true, "limit", false);
    await controller.cancel(ID, "escape");
    slow.release();
    await finishing;
    expect(posted.some((message) => message.kind === "deliver")).toBe(false);
    expect(posted.some((message) => message.kind === "flash")).toBe(false);
  });

  it("lets its engine go after a cancel, even when the wait ran out during the recording", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let unloads = 0;
      const tracked: AsrEngine = { ...engine("Bonjour."), unload: async () => void unloads++ };
      const first = setup({}, "", { engineFor: () => tracked });
      await first.controller.start(ID);
      first.controller.started(ID, false);
      await first.controller.stopped(ID, first.audio.length, true, "stop", false);
      // A second dictation records when the 5 minutes run out: the engine stays for it.
      await first.controller.start(OTHER);
      first.controller.started(OTHER, false);
      vi.advanceTimersByTime(5 * 60_000 + 1);
      expect(unloads).toBe(0);
      await first.controller.cancel(OTHER);
      vi.advanceTimersByTime(5 * 60_000 + 1);
      expect(unloads).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("delivers nothing when ⎋ comes during the pass started at the release", async () => {
    const slow = held("Bonjour.");
    const { controller, posted, audio } = setup({}, "", { engineFor: () => slow.engine });
    await controller.start(ID);
    controller.started(ID, false);
    controller.progress(ID, audio.length, 0.5);
    // The key comes up: the pass starts while the helper records its tail…
    await controller.stop(ID);
    // …and ⎋ cancels before the helper's word.
    await controller.cancel(ID);
    slow.release();
    await controller.stopped(ID, audio.length, true, "cancel");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(posted.some((message) => message.kind === "deliver")).toBe(false);
  });

  it("removes the file of a dictation being transcribed when core closes", async () => {
    const slow = held("Bonjour.");
    const { controller, audio } = setup({}, "", { engineFor: () => slow.engine });
    await controller.start(ID);
    controller.started(ID, false);
    const finishing = controller.stopped(ID, audio.length, true, "stop", false);
    await controller.close();
    expect(existsSync(join(dir, "run", "dictation", `${ID}.pcm`))).toBe(false);
    slow.release();
    await finishing;
  });

  it("forgets a range without touching a dictation said before it, still being transcribed", async () => {
    let clock = 1_000;
    const slow = held("Bonjour.");
    const { controller, posted, audio } = setup({}, "", {
      engineFor: () => slow.engine,
      now: () => clock,
    });
    await controller.start(ID);
    controller.started(ID, false);
    clock = 2_000;
    const finishing = controller.stopped(ID, audio.length, true, "stop", false);
    clock = 5_000;
    controller.forget(3_000, 4_000);
    slow.release();
    await finishing;
    expect(posted.some((message) => message.kind === "deliver")).toBe(true);
  });

  it("reads what the file holds, little-endian, and nothing past its end", () => {
    const path = join(dir, "a.pcm");
    writeFileSync(path, Buffer.from([1, 0, 255, 255, 7]));
    expect([...readSamples(path, 0, 10)]).toEqual([1, -1]);
    expect([...readSamples(join(dir, "missing.pcm"), 0, 4)]).toEqual([]);
  });
});

/** The test's audio as the helper writes it: PCM16 LE. */
function pcm(audio: Int16Array): Buffer {
  const bytes = Buffer.alloc(audio.length * 2);
  audio.forEach((value, i) => bytes.writeInt16LE(value, i * 2));
  return bytes;
}

/** A helper whose acks wait `startMs` and `stopMs` (a Mac under load, 2026-12-25). */
function lateHelper(audio: Int16Array, startMs: number, stopMs: number) {
  const said: string[] = [];
  return {
    said,
    helper: {
      start: async (id: string, path: string) => {
        await new Promise((resolve) => setTimeout(resolve, startMs));
        said.push(`start ${id}`);
        writeFileSync(path, pcm(audio));
      },
      stop: async (id: string) => {
        await new Promise((resolve) => setTimeout(resolve, stopMs));
        said.push(`stop ${id}`);
      },
      cancel: async (id: string) => {
        said.push(`cancel ${id}`);
      },
    },
  };
}

describe("a dictation is never lost (2026-12-25)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Lets the controller's promises run while fake time passes. */
  async function pass(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
  }

  const deliveries = (posted: readonly DictationToMain[]) =>
    posted.filter((message) => message.kind === "deliver");

  it("waits for a helper late at the start and the stop, its progress silent, and pastes", async () => {
    const audio = synthetic([
      ["speech", 1_500],
      ["silence", 300],
    ]);
    const late = lateHelper(audio, 2_500, 5_000);
    const { controller, posted } = setup({}, undefined, { helper: late.helper });
    const starting = controller.start(ID);
    await pass(2_500);
    await starting;
    controller.started(ID, false);
    // Not one progress came: the helper's queue was starved.
    const stopping = controller.stop(ID);
    await pass(5_000);
    await stopping;
    // Past the 3 s core used to give it, the capsule still says it transcribes.
    expect(posted.filter((message) => message.kind === "flash")).toEqual([]);
    expect(posted.at(-1)).toEqual({ kind: "indicator", id: ID, phase: "transcribing" });
    // The helper's word, late: the whole dictation.
    const done = controller.stopped(ID, audio.length, true, "stop");
    await pass(0);
    await done;
    expect(deliveries(posted)).toEqual([
      { kind: "deliver", id: ID, text: "Dis à Téo que le pr part.", output: "paste" },
    ]);
  });

  it("makes the text from the file when the helper never says it ended", async () => {
    const audio = synthetic([
      ["speech", 1_500],
      ["silence", 300],
    ]);
    const { controller, posted, recorded } = setup({}, undefined, {
      helper: {
        start: async (_id, path) => writeFileSync(path, pcm(audio)),
        stop: () => new Promise<void>(() => undefined),
        cancel: async () => undefined,
      },
    });
    await controller.start(ID);
    controller.started(ID, false);
    // One progress, far behind what the file holds.
    controller.progress(ID, 800, 0.4, false, true);
    void controller.stop(ID);
    await pass(29_000);
    expect(deliveries(posted)).toEqual([]);
    await pass(1_500);
    expect(deliveries(posted)).toEqual([expect.objectContaining({ id: ID, output: "paste" })]);
    controller.delivered(ID, "pasted", null);
    expect(recorded).toHaveLength(1);
  });

  it("makes the text from the file when the helper refuses the stop", async () => {
    const audio = synthetic([["speech", 1_200]]);
    const { controller, posted } = setup({}, undefined, {
      helper: {
        start: async (_id, path) => writeFileSync(path, pcm(audio)),
        stop: async () => {
          throw new Error("request.rejected: This dictation is not recording.");
        },
        cancel: async () => undefined,
      },
    });
    await controller.start(ID);
    controller.started(ID, false);
    await controller.stop(ID);
    await pass(0);
    expect(deliveries(posted)).toHaveLength(1);
  });

  it("keeps a dictation whose engine failed, with its mark, and says it is in Dictées", async () => {
    const failing: AsrEngine = {
      ...engine(""),
      transcribe: async () => {
        throw new Error("worker exited");
      },
    };
    const { controller, posted, marks, recorded, audio } = setup({}, undefined, {
      engineFor: () => failing,
    });
    await controller.start(ID);
    controller.started(ID, false);
    await controller.stopped(ID, audio.length, true, "stop");
    expect(deliveries(posted)).toEqual([]);
    expect(posted.at(-1)).toEqual({ kind: "flash", id: ID, flash: "kept" });
    expect(marks).toEqual([expect.objectContaining({ uid: ID, cancelled: false, paused: false })]);
    expect(recorded).toEqual([]);
    // During a pause, its audio is kept as its own run.
    const paused = setup({}, undefined, { engineFor: () => failing, paused: () => true });
    await paused.controller.start(ID);
    paused.controller.started(ID, true);
    await paused.controller.stopped(ID, paused.audio.length, true, "stop", true);
    expect(paused.keptPaused).toEqual([expect.objectContaining({ uid: ID, cancelled: false })]);
    expect(paused.posted.at(-1)).toEqual({ kind: "flash", id: ID, flash: "kept" });
    // Under a zone's hold: nothing is kept, and the capsule says it failed.
    const heldOne = setup({}, undefined, { engineFor: () => failing });
    await heldOne.controller.start(ID);
    heldOne.controller.started(ID, true, true);
    await heldOne.controller.stopped(ID, heldOne.audio.length, true, "stop", true, true);
    expect(heldOne.marks).toEqual([]);
    expect(heldOne.posted.at(-1)).toEqual({ kind: "flash", id: ID, flash: "error" });
  });

  it("gives up the paste after its patience, keeps the text when it comes, and « Recoller » gives it", async () => {
    const slow = held("Le code de la porte.");
    const { controller, posted, recorded, marks, audio } = setup({}, "", {
      engineFor: () => slow.engine,
    });
    await controller.start(ID);
    controller.started(ID, false);
    const finishing = controller.stopped(ID, audio.length, true, "stop");
    // The patience grows with the audio: 1.8 s of it adds 450 ms.
    await pass(10_400);
    expect(posted.some((message) => message.kind === "flash")).toBe(false);
    await pass(100);
    expect(posted.at(-1)).toEqual({ kind: "flash", id: ID, flash: "kept" });
    expect(marks).toEqual([expect.objectContaining({ uid: ID, cancelled: false })]);
    slow.release();
    await finishing;
    expect(deliveries(posted)).toEqual([]);
    expect(recorded).toEqual([
      expect.objectContaining({ uid: ID, text: "Le code de la porte.", outcome: "none" }),
    ]);
    expect(controller.pasteLast().text).toBe("Le code de la porte.");
  });

  it("drops a dictation gone to Dictées whose time is deleted before its text comes", async () => {
    const slow = held("Le code de la porte.");
    const { controller, recorded, audio } = setup({}, "", { engineFor: () => slow.engine });
    await controller.start(ID);
    controller.started(ID, false);
    const finishing = controller.stopped(ID, audio.length, true, "stop");
    await pass(11_000);
    controller.forget(0, Date.now() + 60_000);
    slow.release();
    await finishing;
    expect(recorded).toEqual([]);
    expect(controller.pasteLast().text).toBeNull();
  });

  it("pastes a dictation another key or a click came with, late helper and no progress included", async () => {
    const audio = synthetic([
      ["speech", 1_500],
      ["silence", 300],
    ]);
    const late = lateHelper(audio, 2_500, 5_000);
    const { controller, posted } = setup({}, undefined, { helper: late.helper });
    const starting = controller.start(ID);
    await pass(2_500);
    await starting;
    controller.started(ID, false);
    // Fn held, a click into the field, then the release: a stop, said spoiled.
    const stopping = controller.stop(ID, true);
    await pass(5_000);
    await stopping;
    const done = controller.stopped(ID, audio.length, true, "stop");
    await pass(0);
    await done;
    expect(deliveries(posted)).toHaveLength(1);
  });

  it("ends in silence a spoiled stop in which the helper heard nothing (Fn+←)", async () => {
    const { controller, posted } = setup();
    await controller.start(ID);
    controller.started(ID, false);
    await controller.stop(ID, true);
    await controller.stopped(ID, 16_000, false, "stop");
    expect(deliveries(posted)).toEqual([]);
    expect(posted.some((message) => message.kind === "flash")).toBe(false);
    expect(posted.at(-1)).toEqual({ kind: "indicator", id: ID, phase: "hidden" });
    // A clean release with nothing heard still says so.
    await controller.start(OTHER);
    controller.started(OTHER, false);
    await controller.stop(OTHER);
    await controller.stopped(OTHER, 16_000, false, "stop");
    expect(posted.at(-1)).toEqual({ kind: "flash", id: OTHER, flash: "nothing-heard" });
  });

  /** Audio marked as its own: the engine says whose it read, and whether two met. */
  function marked(marker: number): Int16Array {
    const audio = synthetic([
      ["speech", 1_500],
      ["silence", 300],
    ]);
    for (let i = 0; i < audio.length; i += 400) audio[i] = marker;
    return audio;
  }
  const whose: AsrEngine = {
    ...engine(""),
    transcribe: async (request) => {
      const first = request.samples.includes(12_345);
      const second = request.samples.includes(-12_345);
      const text = first && second ? "Mélange." : first ? "Premier." : second ? "Second." : "";
      return { ...(await engine(text).transcribe(request)), text };
    },
  };

  /** A helper that answers each stop after `stopMs`, and writes each dictation's own audio. */
  function twoHelper(stopMs: number) {
    const said: string[] = [];
    return {
      said,
      helper: {
        start: async (id: string, path: string) => {
          said.push(`start ${id}`);
          writeFileSync(path, pcm(marked(id === ID ? 12_345 : -12_345)));
        },
        stop: async (id: string) => {
          await new Promise((resolve) => setTimeout(resolve, stopMs));
          said.push(`stop ${id}`);
        },
        cancel: async (id: string) => {
          said.push(`cancel ${id}`);
        },
      },
    };
  }

  it.each([
    ["during the tail", 0],
    ["while the helper is 5 s late", 5_000],
  ])("starts a second press %s, and both texts come, each of its own audio", async (_, lateMs) => {
    const two = twoHelper(lateMs);
    const { controller, posted, recorded } = setup({}, undefined, {
      helper: two.helper,
      engineFor: () => whose,
    });
    const length = marked(0).length;
    await controller.start(ID, NOTES);
    controller.started(ID, false);
    void controller.stop(ID);
    await pass(0);
    // The first still waits for its `dictation.stopped`: the next press starts all the same.
    await controller.start(OTHER, NOTES);
    expect(two.said.filter((line) => line.startsWith("start"))).toEqual([
      `start ${ID}`,
      `start ${OTHER}`,
    ]);
    expect(posted).toContainEqual({ kind: "indicator", id: OTHER, phase: "recording", level: 0 });
    await pass(lateMs);
    // The helper ends the first as it starts the second, then the second runs.
    await controller.stopped(ID, length, true, "stop");
    controller.started(OTHER, false);
    void controller.stop(OTHER);
    await pass(lateMs);
    await controller.stopped(OTHER, length, true, "stop");
    await pass(0);
    const texts = posted.flatMap((message) => (message.kind === "deliver" ? [message.text] : []));
    // Both pasted once, in the order they were said, each of its own audio.
    expect(texts).toEqual(["Premier. Second."]);
    controller.delivered(OTHER, "pasted", null);
    expect(recorded.map((entry) => [entry.uid, entry.text, entry.outcome])).toEqual([
      [ID, "Premier.", "pasted"],
      [OTHER, "Second.", "pasted"],
    ]);
  });

  it("closes the capsule of a press refused while another still records", async () => {
    const { controller, posted, helper } = setup();
    await controller.start(ID);
    controller.started(ID, false);
    await controller.start(OTHER);
    expect(helper).toEqual([`start ${ID}`]);
    expect(posted.at(-1)).toEqual({ kind: "indicator", id: OTHER, phase: "hidden" });
  });

  it("waits on for a stop whose ack is late (HelperLate), and pastes what the helper says", async () => {
    const audio = synthetic([
      ["speech", 1_500],
      ["silence", 300],
    ]);
    const { controller, posted } = setup({}, undefined, {
      helper: {
        start: async (_id, path) => writeFileSync(path, pcm(audio)),
        stop: async () => {
          await new Promise((resolve) => setTimeout(resolve, 10_000));
          throw new HelperLate("dictation.stop");
        },
        cancel: async () => undefined,
      },
    });
    await controller.start(ID);
    controller.started(ID, false);
    // The file holds a word more than the helper will say: what is pasted is the helper's.
    void controller.stop(ID);
    await pass(10_500);
    expect(deliveries(posted)).toEqual([]);
    expect(posted.at(-1)).toEqual({ kind: "indicator", id: ID, phase: "transcribing" });
    await pass(1_500);
    await controller.stopped(ID, audio.length, true, "stop");
    await pass(0);
    expect(deliveries(posted)).toEqual([expect.objectContaining({ id: ID, output: "paste" })]);
  });

  it("keeps a dictation whose start ack is late (HelperLate), and pastes it", async () => {
    const audio = synthetic([
      ["speech", 1_500],
      ["silence", 300],
    ]);
    const { controller, posted } = setup({}, undefined, {
      helper: {
        start: async (_id, path) => {
          writeFileSync(path, pcm(audio));
          await new Promise((resolve) => setTimeout(resolve, 10_000));
          throw new HelperLate("dictation.start");
        },
        stop: async () => undefined,
        cancel: async () => undefined,
      },
    });
    const starting = controller.start(ID);
    await pass(10_000);
    await starting;
    expect(posted.filter((message) => message.kind === "flash")).toEqual([]);
    // Its `dictation.started`, later still, is its own, not an unknown one.
    controller.started(ID, false);
    await controller.stop(ID);
    await controller.stopped(ID, audio.length, true, "stop");
    await pass(0);
    expect(deliveries(posted)).toEqual([expect.objectContaining({ id: ID, output: "paste" })]);
  });

  it("ends from its file at once when the helper goes away after acking the stop", async () => {
    const audio = synthetic([
      ["speech", 1_500],
      ["silence", 300],
    ]);
    const { controller, posted } = setup({}, undefined, {
      helper: {
        start: async (_id, path) => writeFileSync(path, pcm(audio)),
        stop: async () => undefined,
        cancel: async () => undefined,
      },
    });
    await controller.start(ID);
    controller.started(ID, false);
    await controller.stop(ID);
    await pass(1_000);
    expect(deliveries(posted)).toEqual([]);
    controller.helperGone();
    await pass(0);
    expect(deliveries(posted)).toEqual([expect.objectContaining({ id: ID, output: "paste" })]);
  });
});

describe("dictations said one after another (amended 2026-12-25)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function pass(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
  }

  const MARKS: Record<string, number> = { [ID]: 21_111, [OTHER]: 22_222, [THIRD]: 23_333 };
  const TEXTS: Record<number, string> = {
    21_111: "Premier.",
    22_222: "Second.",
    23_333: "Troisième.",
  };

  /** Each dictation's own audio, marked, so the engine says whose it read. */
  function own(id: string): Int16Array {
    const audio = synthetic([
      ["speech", 1_500],
      ["silence", 300],
    ]);
    for (let i = 0; i < audio.length; i += 400) audio[i] = MARKS[id] ?? 0;
    return audio;
  }
  const length = own(ID).length;

  /**
   * An engine that answers each dictation when the test opens its gate: one
   * text per marker, « Rien. » for none, and a throw for those told to fail.
   */
  function gated() {
    const gates = new Map<number, { open: () => void; wait: Promise<void> }>();
    const gate = (marker: number) => {
      let entry = gates.get(marker);
      if (entry === undefined) {
        let open = () => undefined as void;
        const wait = new Promise<void>((resolve) => {
          open = resolve;
        });
        entry = { open: () => open(), wait };
        gates.set(marker, entry);
      }
      return entry;
    };
    const failing = new Set<number>();
    const empty = new Set<number>();
    const asr: AsrEngine = {
      ...engine(""),
      transcribe: async (request) => {
        const marker = Object.keys(TEXTS)
          .map(Number)
          .find((value) => request.samples.includes(value));
        if (marker === undefined) return engine("").transcribe(request);
        await gate(marker).wait;
        if (failing.has(marker)) throw new Error("worker exited");
        return engine(empty.has(marker) ? "" : (TEXTS[marker] ?? "")).transcribe(request);
      },
    };
    return {
      engine: asr,
      open: (id: string) => gate(MARKS[id] ?? 0).open(),
      fail: (id: string) => failing.add(MARKS[id] ?? 0),
      empty: (id: string) => empty.add(MARKS[id] ?? 0),
    };
  }

  function chained(
    overrides: Partial<DictationSettings> = {},
    deps: Parameters<typeof setup>[2] = {},
  ) {
    const asr = gated();
    /** Wall time, moved by each press and release: each dictation has a span of its own. */
    let clock = 1_000_000;
    const made = setup(overrides, "", {
      now: () => clock,
      engineFor: () => asr.engine,
      helper: {
        start: async (id, path) => writeFileSync(path, pcm(own(id))),
        stop: async () => undefined,
        cancel: async () => undefined,
      },
      ...deps,
    });
    /** The key pressed in `app`, speech heard, released: its text then waits for its gate. */
    /** Its text, still being made, in `done`: the next press may come before it. */
    const say = async (id: string, app: string | null = NOTES) => {
      await press(id, app);
      clock += 2_000;
      await made.controller.stop(id);
      return { done: made.controller.stopped(id, length, true, "stop") };
    };
    /** Pressed, still held. */
    const press = async (id: string, app: string | null = NOTES) => {
      clock += 2_000;
      await made.controller.start(id, app);
      made.controller.started(id, false);
      made.controller.progress(id, length, 0.5, false, true);
    };
    const release = async (id: string) => {
      clock += 2_000;
      await made.controller.stop(id);
      return made.controller.stopped(id, length, true, "stop");
    };
    const pasted = () =>
      made.posted.flatMap((message) => (message.kind === "deliver" ? [message] : []));
    const rows = () => made.recorded.map((entry) => [entry.uid, entry.text, entry.outcome]);
    return { ...made, asr, say, press, release, pasted, rows };
  }

  it("leaves a lone dictation as it was: the same messages, in the same order, at once", async () => {
    const { controller, posted, asr, say } = chained();
    asr.open(ID);
    await (
      await say(ID)
    ).done;
    // No time passes: nothing waits when nothing follows.
    expect(
      posted.filter((message) => message.kind !== "indicator" || message.phase !== "recording"),
    ).toEqual([
      { kind: "indicator", id: ID, phase: "transcribing" },
      { kind: "indicator", id: ID, phase: "hidden" },
      { kind: "deliver", id: ID, text: "Premier.", output: "paste" },
    ]);
    controller.delivered(ID, "pasted", NOTES);
    expect(controller.pasteLast().text).toBe("Premier.");
  });

  it("pastes two dictations once, in the order said, each its own row and its real outcome", async () => {
    const { controller, posted, marks, asr, say, press, release, pasted, rows } = chained();
    const first = (await say(ID)).done;
    await press(OTHER);
    // The first's text comes while the second records: it waits, the key is held.
    asr.open(ID);
    await first;
    await pass(0);
    expect(pasted()).toEqual([]);
    asr.open(OTHER);
    await release(OTHER);
    expect(pasted()).toEqual([
      { kind: "deliver", id: OTHER, text: "Premier. Second.", output: "paste" },
    ]);
    // The capsule is the second's: it goes as the paste is sent.
    expect(posted.at(-2)).toEqual({ kind: "indicator", id: OTHER, phase: "hidden" });
    controller.delivered(OTHER, "pasted", NOTES);
    expect(rows()).toEqual([
      [ID, "Premier.", "pasted"],
      [OTHER, "Second.", "pasted"],
    ]);
    expect(marks.map((mark) => [mark.uid, mark.appBundleId])).toEqual([
      [ID, NOTES],
      [OTHER, NOTES],
    ]);
    // « Recoller » gives what was pasted last: both.
    expect(controller.pasteLast().text).toBe("Premier. Second.");
  });

  it("pastes a chain of three once, in order", async () => {
    const { controller, asr, say, pasted, rows } = chained();
    const first = (await say(ID)).done;
    const second = (await say(OTHER)).done;
    const third = (await say(THIRD)).done;
    asr.open(THIRD);
    asr.open(OTHER);
    await pass(0);
    expect(pasted()).toEqual([]);
    asr.open(ID);
    await Promise.all([first, second, third]);
    expect(pasted().map((message) => message.text)).toEqual(["Premier. Second. Troisième."]);
    controller.delivered(THIRD, "pasted", NOTES);
    expect(rows().map(([uid]) => uid)).toEqual([ID, OTHER, THIRD]);
  });

  it.each([
    ["cancelled with ⎋", "escape"],
    ["a tap too short", "short"],
  ] as const)("pastes the first alone when the second is %s", async (_, reason) => {
    const { controller, asr, say, press, pasted, rows } = chained();
    const first = (await say(ID)).done;
    await press(OTHER);
    asr.open(ID);
    await first;
    expect(pasted()).toEqual([]);
    // ⎋ after speech: its text is still made, kept marked cancelled, never pasted.
    asr.open(OTHER);
    await controller.cancel(OTHER, reason);
    expect(pasted().map((message) => message.text)).toEqual(["Premier."]);
    controller.delivered(OTHER, "pasted", NOTES);
    expect(rows()).toEqual(
      reason === "escape"
        ? [
            [OTHER, "Second.", "none"],
            [ID, "Premier.", "pasted"],
          ]
        : [[ID, "Premier.", "pasted"]],
    );
  });

  it("pastes the first alone when nothing is heard in the second", async () => {
    const { controller, posted, asr, say, pasted } = chained();
    const first = (await say(ID)).done;
    await controller.start(OTHER, NOTES);
    controller.started(OTHER, false);
    asr.open(ID);
    await first;
    await controller.stop(OTHER);
    await controller.stopped(OTHER, length, false, "stop");
    expect(pasted().map((message) => message.text)).toEqual(["Premier."]);
    // Then the capsule says what came of the second.
    expect(posted.at(-1)).toEqual({ kind: "flash", id: OTHER, flash: "nothing-heard" });
  });

  it("pastes the first alone when the second's engine writes nothing, or fails", async () => {
    for (const how of ["empty", "fail"] as const) {
      const { asr, say, posted, pasted } = chained();
      const first = (await say(ID)).done;
      if (how === "empty") asr.empty(OTHER);
      else asr.fail(OTHER);
      const second = (await say(OTHER)).done;
      asr.open(ID);
      await first;
      asr.open(OTHER);
      await second;
      expect(pasted().map((message) => message.text)).toEqual(["Premier."]);
      // A failed one is kept with its audio, and the capsule says so after the paste.
      if (how === "fail")
        expect(posted.at(-1)).toEqual({ kind: "flash", id: OTHER, flash: "kept" });
    }
  });

  it("pastes the first alone when the second's start is refused, or finds no microphone", async () => {
    for (const refusal of ["refused", "no-microphone"] as const) {
      const { controller, asr, say, pasted, posted } = chained(
        {},
        {
          helper: {
            start: async (id, path) => {
              if (id === OTHER)
                throw new Error(refusal === "refused" ? "busy" : "permission.denied");
              writeFileSync(path, pcm(own(id)));
            },
            stop: async () => undefined,
            cancel: async () => undefined,
          },
        },
      );
      const first = (await say(ID)).done;
      asr.open(ID);
      await controller.start(OTHER, NOTES);
      await first;
      expect(pasted().map((message) => message.text)).toEqual(["Premier."]);
      // Said at once; the first, made after, is pasted when it comes.
      expect(posted).toContainEqual({
        kind: "flash",
        id: OTHER,
        flash: refusal === "refused" ? "error" : "no-microphone",
      });
    }
  });

  it("waits for the first when the second is ready before it", async () => {
    const { asr, say, pasted } = chained();
    const first = (await say(ID)).done;
    asr.open(OTHER);
    await (
      await say(OTHER)
    ).done;
    await pass(5_000);
    expect(pasted()).toEqual([]);
    asr.open(ID);
    await first;
    expect(pasted().map((message) => message.text)).toEqual(["Premier. Second."]);
  });

  it("keeps a first too slow in Dictées, pastes the second, and says so after the paste", async () => {
    const { controller, posted, marks, asr, say, pasted, rows } = chained();
    const first = (await say(ID)).done;
    asr.open(OTHER);
    await (
      await say(OTHER)
    ).done;
    // The first's patience: 10 s, and a quarter of its 1.8 s.
    await pass(10_400);
    expect(pasted()).toEqual([]);
    await pass(100);
    expect(pasted()).toEqual([{ kind: "deliver", id: OTHER, text: "Second.", output: "paste" }]);
    expect(posted.at(-1)).toEqual({ kind: "flash", id: OTHER, flash: "kept" });
    expect(marks[0]).toMatchObject({ uid: ID, cancelled: false, appBundleId: null });
    asr.open(ID);
    await first;
    controller.delivered(OTHER, "pasted", NOTES);
    expect(rows()).toEqual([
      [ID, "Premier.", "none"],
      [OTHER, "Second.", "pasted"],
    ]);
    // What was pasted last is the second: the first's late text does not take « Recoller ».
    expect(controller.pasteLast().text).toBe("Second.");
  });

  it.each([
    ["another app", MAIL],
    ["an app the helper could not name", null],
  ])(
    "never mixes in %s: the first goes to Dictées, said after the second's paste",
    async (_, app) => {
      const { controller, posted, marks, asr, say, press, release, pasted, rows } = chained();
      const first = (await say(ID, NOTES)).done;
      await press(OTHER, app);
      asr.open(ID);
      await first;
      // Its row at once, its text kept, never pasted.
      expect(marks).toEqual([expect.objectContaining({ uid: ID, cancelled: false })]);
      expect(rows()).toEqual([[ID, "Premier.", "none"]]);
      asr.open(OTHER);
      await release(OTHER);
      expect(pasted()).toEqual([{ kind: "deliver", id: OTHER, text: "Second.", output: "paste" }]);
      expect(posted.at(-1)).toEqual({ kind: "flash", id: OTHER, flash: "kept" });
      controller.delivered(OTHER, "pasted", app);
      expect(rows()).toEqual([
        [ID, "Premier.", "none"],
        [OTHER, "Second.", "pasted"],
      ]);
      expect(controller.pasteLast().text).toBe("Second.");
    },
  );

  /** What the second's capsule is told, past its recording. */
  const told = (posted: readonly DictationToMain[]) =>
    posted.filter(
      (message) =>
        message.kind !== "deliver" &&
        "id" in message &&
        message.id === OTHER &&
        !(message.kind === "indicator" && message.phase === "recording"),
    );
  const hidden = { kind: "indicator", id: OTHER, phase: "hidden" } as const;
  const transcribing = { kind: "indicator", id: OTHER, phase: "transcribing" } as const;
  const flash = (word: string) => ({ kind: "flash", id: OTHER, flash: word });

  it.each([
    ["cancelled with ⎋", [hidden, flash("kept")]],
    ["a tap too short", [hidden, flash("kept")]],
    ["silent", [transcribing, hidden, flash("kept")]],
    ["silent, another key with it (Fn+←)", [transcribing, hidden, flash("kept")]],
    ["written as nothing by its engine", [transcribing, hidden, flash("kept")]],
    ["failed by its engine", [transcribing, hidden, flash("kept")]],
    ["ended without a microphone", [hidden, flash("no-microphone")]],
    ["ended by an error", [hidden, flash("error")]],
    ["refused at its start", [hidden, flash("error")]],
  ] as const)(
    "ends on « Gardée dans Dictées » for a first set aside when the second is %s, « Aucun micro » and « Erreur » first",
    async (how, expected) => {
      const made = chained(
        {},
        {
          helper: {
            start: async (id, path) => {
              if (id === OTHER && how === "refused at its start") throw new Error("busy");
              writeFileSync(path, pcm(own(id)));
            },
            stop: async () => undefined,
            cancel: async () => undefined,
          },
        },
      );
      const { controller, posted, asr, say, press, release } = made;
      asr.open(ID);
      const first = (await say(ID, NOTES)).done;
      if (how === "refused at its start") {
        await controller.start(OTHER, MAIL);
      } else {
        await press(OTHER, MAIL);
      }
      await first;
      if (how === "cancelled with ⎋") {
        asr.open(OTHER);
        await controller.cancel(OTHER, "escape");
      } else if (how === "a tap too short") {
        await controller.cancel(OTHER, "short");
      } else if (how.startsWith("silent")) {
        await controller.stop(OTHER, how !== "silent");
        await controller.stopped(OTHER, length, false, "stop");
      } else if (how === "written as nothing by its engine" || how === "failed by its engine") {
        if (how === "failed by its engine") asr.fail(OTHER);
        else asr.empty(OTHER);
        asr.open(OTHER);
        await release(OTHER);
      } else if (how === "ended without a microphone") {
        await controller.stopped(OTHER, length, true, "no-microphone");
      } else if (how === "ended by an error") {
        await controller.stopped(OTHER, length, true, "error");
      }
      await pass(0);
      expect(made.pasted()).toEqual([]);
      expect(told(posted)).toEqual(expected);
      // The first is in Dictées all the same.
      expect(made.rows()[0]).toEqual([ID, "Premier.", "none"]);
    },
  );

  it("never hides the capsule after a flash, even when the first's row comes after the second ended", async () => {
    let stopFirst = () => undefined as void;
    const firstStops = new Promise<void>((resolve) => {
      stopFirst = resolve;
    });
    const { controller, posted, asr, press } = chained();
    asr.open(ID);
    await press(ID, NOTES);
    await controller.stop(ID);
    // The helper says the first ended only after the second, said elsewhere, heard nothing.
    await press(OTHER, MAIL);
    await controller.stop(OTHER);
    await controller.stopped(OTHER, length, false, "stop");
    void firstStops.then(() => controller.stopped(ID, length, true, "stop"));
    stopFirst();
    await pass(0);
    expect(told(posted)).toEqual([transcribing, hidden, flash("nothing-heard"), flash("kept")]);
  });

  it("never pastes a first deleted while it waits, alone or joined, nor gives it again", async () => {
    const { controller, recorded, asr, say, press, release, pasted } = chained();
    const first = (await say(ID)).done;
    await press(OTHER);
    asr.open(ID);
    await first;
    // « Effacer » over the first's time (1,002,000 to 1,004,000) while the second records.
    controller.forget(1_001_000, 1_005_000);
    asr.open(OTHER);
    await release(OTHER);
    expect(pasted().map((message) => message.text)).toEqual(["Second."]);
    controller.delivered(OTHER, "pasted", NOTES);
    expect(recorded.map((entry) => entry.uid)).toEqual([OTHER]);
    expect(controller.pasteLast().text).toBe("Second.");
  });

  it("drops from « Recoller » and from the rows a part deleted before the helper answers", async () => {
    const { controller, recorded, asr, say, pasted } = chained();
    const first = (await say(ID)).done;
    const second = (await say(OTHER)).done;
    asr.open(ID);
    asr.open(OTHER);
    await Promise.all([first, second]);
    expect(pasted().map((message) => message.text)).toEqual(["Premier. Second."]);
    // The first deleted while the paste is on its way: its row never comes, « Recoller » gives the rest.
    controller.forget(1_001_000, 1_005_000);
    controller.delivered(OTHER, "pasted", NOTES);
    expect(recorded.map((entry) => entry.uid)).toEqual([OTHER]);
    expect(controller.pasteLast().text).toBe("Second.");
    // Deleted after its row was made: « Recoller » never gives it either.
    const again = chained();
    const one = (await again.say(ID)).done;
    const two = (await again.say(OTHER)).done;
    again.asr.open(ID);
    again.asr.open(OTHER);
    await Promise.all([one, two]);
    again.controller.delivered(OTHER, "pasted", NOTES);
    again.recorded.splice(0, 1);
    expect(again.controller.pasteLast().text).toBe("Second.");
  });

  it("copies both when « Copier seulement » is set", async () => {
    const { controller, asr, say, pasted, rows } = chained({ output: "copy" });
    const first = (await say(ID)).done;
    const second = (await say(OTHER)).done;
    asr.open(OTHER);
    asr.open(ID);
    await Promise.all([first, second]);
    expect(pasted()).toEqual([
      { kind: "deliver", id: OTHER, text: "Premier. Second.", output: "copy" },
    ]);
    controller.delivered(OTHER, "copied", NOTES);
    expect(rows()).toEqual([
      [ID, "Premier.", "copied"],
      [OTHER, "Second.", "copied"],
    ]);
  });
});
