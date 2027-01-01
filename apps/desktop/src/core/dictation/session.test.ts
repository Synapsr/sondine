import {
  PARAKEET_CAPABILITIES,
  PARAKEET_ULTRA_MANIFEST,
  PARAKEET_RESOURCES,
  type AsrEngine,
  type AsrRequest,
} from "@sondine/engines";
import { describe, expect, it } from "vitest";
import { synthetic } from "./synthetic-audio";
import { SAMPLE_RATE } from "./pieces";
import { DICTATION_MAX_SECONDS } from "@sondine/protocol";
import { DICTATION_MAX_MS, DictationSession } from "./session";
import { shareEngine } from "@sondine/engines";

/** An engine that writes how long each request was, in tenths of a second. */
function fakeEngine() {
  const requests: AsrRequest[] = [];
  const engine: AsrEngine = {
    manifest: PARAKEET_ULTRA_MANIFEST,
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
async function dictate(
  audio: Int16Array,
  releaseMs: number,
  deps: Partial<ConstructorParameters<typeof DictationSession>[1]> = {},
  engine = fakeEngine(),
) {
  const { requests } = engine;
  const session = new DictationSession("d", {
    engine: engine.engine,
    language: "fr",
    read: async (from, to) => audio.slice(from, to),
    onLive: () => undefined,
    early: true,
    ...deps,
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

    it("does not start early on an engine not measured for it", async () => {
      const audio = synthetic([
        ["speech", 2_000],
        ["silence", 500],
      ]);
      const { result } = await dictate(audio, 2_200, { early: false });
      expect(result.early).toBe(false);
      expect(result.text).toBe("[25]");
    });

    it("guesses the language again on the whole dictation when it starts again", async () => {
      const audio = synthetic([
        ["speech", 2_000],
        ["silence", 400],
        ["speech", 300],
        ["silence", 300],
      ]);
      const guessed: number[] = [];
      const { result, requests } = await dictate(audio, 2_200, {
        language: undefined,
        guessLanguage: async (samples) => {
          guessed.push(samples.length);
          if (samples.length < 2_000 * 16) return undefined;
          return samples.length > 2_300 * 16 ? "fr" : "en";
        },
      });
      expect(result.early).toBe(false);
      // The early pass's guess (on 2.2 s) is not the one the whole pass used.
      expect(requests.at(-1)?.language).toBe("fr");
      expect(guessed.at(-1)).toBe(audio.length);
    });

    it("keeps the pieces when the tail takes it past the longest whole pass", async () => {
      const audio = synthetic([
        ["speech", 1_500],
        ["silence", 600],
        ["speech", 900],
        ["silence", 600],
      ]);
      // A whole pass up to 3.3 s; silent from 3.0 s, the release at 3.2 s, the tail to 3.6 s.
      const { result, requests } = await dictate(audio, 3_200, { wholeMaxMs: 3_300 });
      expect(result.early).toBe(false);
      // Within a second of it at the release: nothing started early.
      expect(requests.some((request) => request.samples.length === 3_200 * 16)).toBe(false);
      expect(result.pieces).toBeGreaterThan(1);
    });

    it("starts again when the early pass found no words", async () => {
      const audio = synthetic([
        ["speech", 2_000],
        ["silence", 500],
      ]);
      const engine = fakeEngine();
      const base = engine.engine.transcribe.bind(engine.engine);
      engine.engine = {
        ...engine.engine,
        transcribe: async (request, options) => {
          const result = await base(request, options);
          return request.samples.length === 2_200 * 16 ? { ...result, text: " " } : result;
        },
      };
      const { result } = await dictate(audio, 2_200, {}, engine);
      expect(result.early).toBe(false);
      expect(result.text).toBe("[25]");
    });

    /**
     * The order the shared worker runs requests in from the release on, the
     * early pass held until its abort and background work asked meanwhile.
     */
    async function orderAfterTheRelease(
      audio: Int16Array,
      releaseMs: number,
      deps: Partial<ConstructorParameters<typeof DictationSession>[1]> = {},
    ) {
      const order: string[] = [];
      let released = false;
      let held = false;
      const worker: AsrEngine = {
        ...fakeEngine().engine,
        async transcribe(request, options) {
          // What runs from the release on (the live text's piece before it is aborted then).
          if (!released) return fakeEngine().engine.transcribe(request, options);
          order.push(
            request.id.startsWith("d-") ? `dictation ${request.samples.length}` : "background",
          );
          if (!held && request.id.startsWith("d-")) {
            held = true;
            // The early pass runs until its abort, and stops 5 ms later, as a worker does.
            await new Promise<void>((resolve) => {
              options?.signal?.addEventListener("abort", () => setTimeout(resolve, 5));
            });
            throw new Error("aborted");
          }
          return fakeEngine().engine.transcribe(request, options);
        },
      };
      const [background, dictation] = shareEngine(worker, 2, { first: [1] });
      if (background === undefined || dictation === undefined) throw new Error("no handles");
      const session = new DictationSession("d", {
        engine: dictation,
        language: "fr",
        read: async (from, to) => audio.slice(from, to),
        onLive: () => undefined,
        early: true,
        ...deps,
      });
      session.progress((releaseMs * SAMPLE_RATE) / 1000);
      await settle();
      released = true;
      session.release();
      // Once the early pass runs, background work is asked and waits for the worker.
      for (let wait = 0; wait < 50 && !held; wait++) await settle();
      const waiting = background.transcribe({
        id: "live",
        samples: audio.slice(0, 1_600),
        sampleRate: SAMPLE_RATE,
        speakers: false,
        timestamps: false,
      });
      const result = await session.finish(audio.length);
      await waiting;
      return { order, result };
    }

    it("asks the pass again before the early one lets the shared worker go", async () => {
      const audio = synthetic([
        ["speech", 2_000],
        ["silence", 400],
        ["speech", 300],
        ["silence", 300],
      ]);
      const { order, result } = await orderAfterTheRelease(audio, 2_200);
      expect(result.early).toBe(false);
      expect(order).toEqual([`dictation ${2_200 * 16}`, `dictation ${audio.length}`, "background"]);
    });

    it("asks its first piece before the early pass lets go, when late progress hid how long it was", async () => {
      const audio = synthetic([
        ["speech", 1_500],
        ["silence", 800],
        ["speech", 1_200],
        ["silence", 300],
      ]);
      // Silent at 2.2 s, when the last progress came; the dictation was 3.8 s, past its longest
      // whole pass (3.3 s).
      const { order, result } = await orderAfterTheRelease(audio, 2_200, { wholeMaxMs: 3_300 });
      expect(result.early).toBe(false);
      expect(result.pieces).toBeGreaterThan(1);
      expect(order[0]).toBe(`dictation ${2_200 * 16}`);
      expect(order[1]).not.toBe("background");
      expect(order.at(-1)).toBe("background");
    });

    it("guesses once, even with no answer, before asking the pass again", async () => {
      const audio = synthetic([
        ["speech", 2_000],
        ["silence", 400],
        ["speech", 300],
        ["silence", 300],
      ]);
      const { order } = await orderAfterTheRelease(audio, 2_200, {
        language: undefined,
        // A guess that takes a moment and finds nothing, every time.
        guessLanguage: async () => {
          await new Promise((resolve) => setTimeout(resolve, 15));
          return undefined;
        },
      });
      expect(order).toEqual([`dictation ${2_200 * 16}`, `dictation ${audio.length}`, "background"]);
    });

    it("rejects, without an unhandled error, when cancelled while the early pass is slow to stop", async () => {
      const audio = synthetic([
        ["speech", 2_000],
        ["silence", 400],
        ["speech", 300],
        ["silence", 300],
      ]);
      let stopEarly = () => undefined as void;
      let released = false;
      let started = false;
      const worker: AsrEngine = {
        ...fakeEngine().engine,
        async transcribe(request, options) {
          if (!released || started || !request.id.startsWith("d-")) {
            return fakeEngine().engine.transcribe(request, options);
          }
          started = true;
          // The early pass's worker acknowledges its abort only much later.
          await new Promise<void>((resolve) => {
            stopEarly = resolve;
          });
          throw new Error("aborted");
        },
      };
      const [dictation] = shareEngine(worker, 1);
      if (dictation === undefined) throw new Error("no handle");
      const session = new DictationSession("d", {
        engine: dictation,
        language: "fr",
        read: async (from, to) => audio.slice(from, to),
        onLive: () => undefined,
        early: true,
      });
      const unhandled: unknown[] = [];
      const record = (reason: unknown) => unhandled.push(reason);
      process.on("unhandledRejection", record);
      try {
        session.progress((2_200 * SAMPLE_RATE) / 1000);
        await settle();
        released = true;
        session.release();
        for (let wait = 0; wait < 50 && !started; wait++) await settle();
        // Its outcome watched from the start, as the controller does.
        const finishing = session.finish(audio.length).then(
          () => "finished",
          (error: unknown) => error,
        );
        await settle();
        session.cancel();
        await settle();
        stopEarly();
        expect(await finishing).toBeInstanceOf(Error);
        await settle();
        expect(unhandled).toEqual([]);
      } finally {
        process.off("unhandledRejection", record);
      }
    });

    it("does without the early pass when reading at the release fails", async () => {
      const audio = synthetic([
        ["speech", 1_800],
        ["silence", 700],
      ]);
      let failing = false;
      const { engine } = fakeEngine();
      const session = new DictationSession("d", {
        engine,
        language: "fr",
        read: async (from, to) => {
          if (failing) throw new Error("read failed");
          return audio.slice(from, to);
        },
        onLive: () => undefined,
        early: true,
      });
      const unhandled: unknown[] = [];
      const record = (reason: unknown) => unhandled.push(reason);
      process.on("unhandledRejection", record);
      try {
        session.progress((2_000 * SAMPLE_RATE) / 1000);
        await settle();
        // The helper wrote more by the release, and reading it fails from now on.
        failing = true;
        session.progress((2_200 * SAMPLE_RATE) / 1000);
        await settle();
        session.release();
        await settle();
        session.cancel();
        await settle();
        expect(unhandled).toEqual([]);
      } finally {
        process.off("unhandledRejection", record);
      }
    });

    it("asks nothing more once cancelled while it finishes", async () => {
      const audio = synthetic([
        ["speech", 2_000],
        ["silence", 500],
      ]);
      const { engine, requests } = fakeEngine();
      const session = new DictationSession("d", {
        engine,
        language: "fr",
        read: async (from, to) => audio.slice(from, to),
        onLive: () => undefined,
        early: true,
      });
      session.progress((2_200 * SAMPLE_RATE) / 1000);
      await settle();
      session.release();
      const finishing = session.finish(audio.length);
      session.cancel();
      await expect(finishing).rejects.toThrow("cancelled");
      await settle();
      expect(requests.length).toBeLessThanOrEqual(1);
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

  it("asks the model nothing for seconds of silence, whatever let the dictation through", async () => {
    // Cohere Transcribe 2 Nano writes a sentence on 3 s of digital silence.
    const { result, requests } = await dictate(synthetic([["silence", 3_000]]), 2_800);
    expect(result.text).toBe("");
    expect(requests).toEqual([]);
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
