import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildVocabulary } from "@sondine/core";
import {
  DEFAULT_DICTATION_SETTINGS,
  parseDictationSettings,
  type DictationSettings,
  type SondineDictationInput,
} from "@sondine/db";
import {
  PARAKEET_CAPABILITIES,
  PARAKEET_MANIFEST,
  PARAKEET_RESOURCES,
  type AsrEngine,
} from "@sondine/engines";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DictationToMain } from "../../shared/core-messages";
import { DictationController, readSamples } from "./controller";
import { synthetic } from "./synthetic-audio";

const ID = "6f1d6c1e-2f6b-4d61-9d0e-5c3a0f2b1a10";

function engine(text: string): AsrEngine {
  return {
    manifest: PARAKEET_MANIFEST,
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

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sondine-dictate-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup(overrides: Partial<DictationSettings> = {}, text = " Dis à Théo que le pr part. ") {
  let settings: DictationSettings = { ...DEFAULT_DICTATION_SETTINGS, enabled: true, ...overrides };
  const posted: DictationToMain[] = [];
  const recorded: SondineDictationInput[] = [];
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
        artifactId: "parakeet-tdt-0.6b-v3-f16",
        runtime: "speech.cpp",
        available: true,
        languages: ["fr", "en"],
        detectsLanguage: true,
        waitMs: 160,
        highlight: "hears-language",
      },
    ],
    vocabulary: () => buildVocabulary({ names: ["Téo"], corrections: [] }),
    record: (input) => recorded.push(input),
    episodeAudio: () => audio,
  });
  return { controller, posted, recorded, helper, audio };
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

  it("keeps nothing of a dictation made during a pause", async () => {
    const { controller, recorded, audio } = setup();
    await controller.start(ID);
    controller.started(ID, true);
    await controller.stopped(ID, audio.length, true, "stop");
    controller.delivered(ID, "pasted", null);
    expect(recorded).toHaveLength(0);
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

  it("redoes a dictation from its audio and copies the text", async () => {
    const { controller, posted } = setup({}, "Bonjour.");
    expect(await controller.redo(7, undefined)).toEqual({ text: "Bonjour." });
    expect(posted.at(-1)).toMatchObject({ kind: "deliver", text: "Bonjour.", output: "copy" });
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
  it("reads what the file holds, little-endian, and nothing past its end", () => {
    const path = join(dir, "a.pcm");
    writeFileSync(path, Buffer.from([1, 0, 255, 255, 7]));
    expect([...readSamples(path, 0, 10)]).toEqual([1, -1]);
    expect([...readSamples(join(dir, "missing.pcm"), 0, 4)]).toEqual([]);
  });
});
