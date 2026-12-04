import {
  PARAKEET_CAPABILITIES,
  PARAKEET_MANIFEST,
  PARAKEET_RESOURCES,
  type AsrEngine,
  type AsrRequest,
} from "@sondine/engines";
import { describe, expect, it } from "vitest";
import { synthetic } from "./synthetic-audio";
import { SAMPLE_RATE } from "./pieces";
import { DICTATION_MAX_SECONDS } from "@sondine/protocol";
import { DICTATION_MAX_MS, DictationSession } from "./session";

/** An engine that writes how long each request was, in tenths of a second. */
function fakeEngine() {
  const requests: AsrRequest[] = [];
  const engine: AsrEngine = {
    manifest: PARAKEET_MANIFEST,
    capabilities: PARAKEET_CAPABILITIES,
    resources: PARAKEET_RESOURCES,
    state: () => "ready",
    pid: () => undefined,
    load: async () => ({ loadMs: 0 }),
    unload: async () => undefined,
    async transcribe(request, options) {
      requests.push(request);
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (options?.signal?.aborted === true) throw new Error("aborted");
      return {
        requestId: request.id,
        text: `[${Math.round((request.samples.length * 10) / SAMPLE_RATE)}]`,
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
      };
    },
  };
  return { engine, requests };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** Records until `releaseMs`, releases, then the helper writes up to the end and stops. */
async function dictate(audio: Int16Array, releaseMs: number) {
  const { engine, requests } = fakeEngine();
  const session = new DictationSession("d", {
    engine,
    language: "fr",
    read: async (from, to) => audio.slice(from, to),
    onLive: () => undefined,
  });
  const released = (releaseMs * SAMPLE_RATE) / 1000;
  for (let at = 1_600; at <= released; at += 1_600) {
    session.progress(at);
    await settle();
  }
  session.progress(released);
  session.release();
  await settle();
  const result = await session.finish(audio.length);
  return { result, requests };
}

describe("DictationSession", () => {
  it("shows the pieces while speaking, then transcribes the whole dictation at the release", async () => {
    const audio = synthetic([
      ["speech", 2_000],
      ["silence", 500],
      ["speech", 1_500],
      ["silence", 200],
    ]);
    const { engine, requests } = fakeEngine();
    let clock = 0;
    const live: string[] = [];
    const session = new DictationSession("d1", {
      engine,
      language: "fr",
      read: async (from, to) => audio.slice(from, to),
      onLive: (text) => live.push(text),
      now: () => clock,
    });
    // The helper says what it wrote every 100 ms.
    for (let at = 1_600; at <= audio.length; at += 1_600) {
      clock += 100;
      session.progress(at);
      await settle();
    }
    const result = await session.finish(audio.length);
    // The pieces gave the live text; the release transcribes it all at once.
    expect(result.pieces).toBe(1);
    expect(result.text).toBe("[42]");
    expect(requests.every((request) => request.language === "fr" && !request.speakers)).toBe(true);
    expect(live.length).toBeGreaterThan(0);
    expect(live.some((text) => text.startsWith("[2"))).toBe(true);
  });

  describe("the pass started at the release", () => {
    it("keeps its text when the tail is silent: no second pass", async () => {
      const audio = synthetic([
        ["speech", 2_000],
        ["silence", 500],
      ]);
      const { result, requests } = await dictate(audio, 2_200);
      expect(result.early).toBe(true);
      // Only what was written at the release, once, at the end.
      expect(result.text).toBe("[22]");
      expect(requests.at(-1)?.samples.length).toBe((2_200 * SAMPLE_RATE) / 1000);
    });

    it("starts again on the whole dictation when the release falls in the last word", async () => {
      const audio = synthetic([
        ["speech", 2_000],
        ["silence", 300],
      ]);
      const { result, requests } = await dictate(audio, 1_900);
      expect(result.early).toBe(false);
      // Still speaking at the release: no pass started then, one on the whole dictation.
      expect(requests.filter((request) => request.samples.length >= 1_900 * 16)).toHaveLength(1);
      // The same text as a pass on the whole dictation (main's).
      expect(result.text).toBe("[23]");
      expect(requests.at(-1)?.samples.length).toBe(audio.length);
    });

    it("hears a word's end shorter than a syllable after the release", async () => {
      const audio = synthetic([
        ["speech", 2_000],
        ["silence", 400],
        ["speech", 60],
        ["silence", 300],
      ]);
      const { result } = await dictate(audio, 2_200);
      expect(result.early).toBe(false);
      expect(result.text).toBe("[28]");
    });

    it("gives nothing once cancelled during the pass", async () => {
      const audio = synthetic([
        ["speech", 2_000],
        ["silence", 300],
      ]);
      const { engine, requests } = fakeEngine();
      const session = new DictationSession("d", {
        engine,
        language: "fr",
        read: async (from, to) => audio.slice(from, to),
        onLive: () => undefined,
      });
      session.progress(audio.length);
      await settle();
      session.release();
      session.cancel();
      await settle();
      await expect(session.finish(audio.length)).rejects.toThrow("cancelled");
      expect(requests.length).toBeLessThanOrEqual(2);
    });
  });

  it("asks the guessed language of a model that cannot find it, once it is found", async () => {
    const audio = synthetic([
      ["speech", 2_000],
      ["silence", 300],
    ]);
    const { engine, requests } = fakeEngine();
    const heard: number[] = [];
    const session = new DictationSession("d5", {
      engine,
      language: undefined,
      guessLanguage: async (samples) => {
        heard.push(samples.length);
        return heard.length === 1 ? undefined : "fr";
      },
      read: async (from, to) => audio.slice(from, to),
      onLive: () => undefined,
      now: () => 0,
    });
    session.progress(audio.length);
    await settle();
    await session.finish(audio.length);
    // Not found on the first try: asked again with the next request, then kept.
    expect(heard.length).toBe(2);
    expect(requests.at(-1)?.language).toBe("fr");
  });

  it("past its longest whole pass, keeps the pieces and leaves out a silent end", async () => {
    const audio = synthetic([
      ["speech", 2_000],
      ["silence", 500],
      ["speech", 1_500],
      ["silence", 900],
    ]);
    const { engine } = fakeEngine();
    let clock = 0;
    const session = new DictationSession("d4", {
      engine,
      language: undefined,
      read: async (from, to) => audio.slice(from, to),
      onLive: () => undefined,
      now: () => clock,
      wholeMaxMs: 1_000,
    });
    for (let at = 1_600; at <= audio.length; at += 1_600) {
      clock += 100;
      session.progress(at);
      await settle();
    }
    const result = await session.finish(audio.length);
    // Two pieces cut at the pauses; the silence after the last one is no third.
    expect(result.text).toBe("[22] [20]");
    expect(result.pieces).toBe(2);
  });

  it("gives an empty text for silence", async () => {
    const audio = synthetic([["silence", 50]]);
    const { engine } = fakeEngine();
    const session = new DictationSession("d2", {
      engine,
      language: undefined,
      read: async (from, to) => audio.slice(from, to),
      onLive: () => undefined,
    });
    expect((await session.finish(audio.length)).text).toBe("");
  });

  it("refuses to finish twice and stops at cancel", async () => {
    const audio = synthetic([["speech", 1_000]]);
    const { engine, requests } = fakeEngine();
    const session = new DictationSession("d3", {
      engine,
      language: undefined,
      read: async (from, to) => audio.slice(from, to),
      onLive: () => undefined,
    });
    session.cancel();
    session.progress(audio.length);
    await settle();
    expect(requests).toHaveLength(0);
    await expect(session.finish(audio.length)).rejects.toThrow(/cancelled/u);
  });

  it("hears a dictation as long as the helper records it, its tail included", () => {
    // The helper stops at DICTATION_MAX_SECONDS, then writes its tail (up to 600 ms).
    expect(DICTATION_MAX_MS).toBeGreaterThanOrEqual(DICTATION_MAX_SECONDS * 1_000 + 600);
  });
});
