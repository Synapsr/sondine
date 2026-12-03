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
