import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AsrEngine, AsrRequest, AsrResult } from "./contract.ts";
import {
  LIGHT_PARAKEET_RESOURCES,
  LIGHT_QWEN3_RESOURCES,
  lightArtifactsFor,
  lightTextFor,
} from "./light-engines.ts";
import {
  createLightEngine,
  lightManifest,
  parseDiarization,
  speechDiarizer,
  splitAtVoices,
  waveFile,
  type Diarize,
  type VoiceTurn,
} from "./light.ts";
import { LIGHT_ASR_ARTIFACT, PARAKEET_ARTIFACT } from "./models/catalog.ts";
import { PARAKEET_MANIFEST } from "./parakeet.ts";

const turn = (speaker: string, start: number, end: number): VoiceTurn => ({ speaker, start, end });

describe("splitAtVoices", () => {
  it("cuts a region where the main voice changes and keeps the floor through an overlap", () => {
    const pieces = splitAtVoices([{ start: 0, end: 10 }], [turn("a", 0, 6), turn("b", 5, 10)], 10);
    expect(pieces.map((p) => p.speaker)).toEqual(["a", "b"]);
    expect(pieces[0]?.end).toBeCloseTo(6);
  });

  it("joins a piece under half a second to the one before", () => {
    const pieces = splitAtVoices(
      [{ start: 0, end: 6 }],
      [turn("a", 0, 3), turn("b", 3, 3.2), turn("a", 3.2, 6)],
      6,
    );
    expect(pieces).toHaveLength(1);
    expect(pieces[0]?.speaker).toBe("a");
  });

  it("joins a short first piece to the next one, so nothing of the region is lost", () => {
    const pieces = splitAtVoices(
      [{ start: 0, end: 2 }],
      [turn("a", 0, 0.15), turn("b", 0.15, 2)],
      2,
    );
    expect(pieces).toEqual([{ start: 0, end: 2, speaker: "b" }]);
  });

  it("names no voice in a region nobody was heard in", () => {
    expect(splitAtVoices([{ start: 1, end: 2 }], [], 3)).toEqual([
      { start: 1, end: 2, speaker: "?" },
    ]);
  });
});

describe("parseDiarization", () => {
  it("reads speech.cpp's JSON line, and drops a segment it cannot read", () => {
    const line = JSON.stringify({
      file: "/dev/stdin",
      segments: [
        { start: 0, end: 1.5, speaker: 0 },
        { start: 2, end: 2, speaker: 1 },
        { start: 3, end: 4, speaker: 1 },
      ],
    });
    expect(parseDiarization(`${line}\n`)).toEqual([turn("0", 0, 1.5), turn("1", 3, 4)]);
  });

  it("refuses output that is not the diarizer's", () => {
    expect(() => parseDiarization("")).toThrow(/wrote nothing/);
    expect(() => parseDiarization("speech: loaded")).toThrow(/no JSON/);
    expect(() => parseDiarization("{}")).toThrow(/no segments/);
  });
});

describe("waveFile", () => {
  it("writes a 16 kHz mono 16-bit header the size of the samples", () => {
    const file = waveFile(new Int16Array([1, -1, 2]));
    expect(file.subarray(0, 4).toString()).toBe("RIFF");
    expect(file.readUInt32LE(24)).toBe(16_000);
    expect(file.readUInt32LE(40)).toBe(6);
    expect(file.byteLength).toBe(50);
  });
});

/**
 * A text engine as a speech worker behaves: absent until a load or a
 * request starts it, which answers each piece with its length. `events` says
 * what happened to it, in order.
 */
function fakeText(
  answer: (request: AsrRequest) => Partial<AsrResult> = () => ({}),
  {
    warm = false,
    unloadGate,
    loadGate,
  }: { warm?: boolean; unloadGate?: Promise<void>; loadGate?: Promise<void> } = {},
) {
  const asked: AsrRequest[] = [];
  const events: string[] = [];
  let loaded = warm;
  const engine: AsrEngine = {
    manifest: PARAKEET_MANIFEST,
    resources: LIGHT_QWEN3_RESOURCES,
    capabilities: {
      streaming: "none",
      nativeSpeakers: false,
      wordTimestamps: false,
      languages: ["fr"],
      maxRequestSeconds: 600,
      locality: "device",
    },
    state: () => (loaded ? "ready" : "absent"),
    pid: () => (loaded ? 42 : undefined),
    load: async () => {
      events.push("text.load");
      await loadGate;
      loaded = true;
      return { loadMs: 0 };
    },
    unload: async () => {
      events.push("text.unload");
      // Its process takes a while to exit: still there until then.
      await unloadGate;
      loaded = false;
    },
    transcribe: (request, opts) => {
      if (opts?.signal?.aborted === true) return Promise.reject(new Error("cancelled"));
      if (!loaded) events.push("text.load");
      loaded = true;
      events.push("text.transcribe");
      asked.push(request);
      return Promise.resolve({
        requestId: request.id,
        text: `piece of ${(request.samples.length / 16_000).toFixed(1)} s`,
        stop: "complete",
        segments: [],
        languages: [],
        provenance: {
          engineId: "text",
          engineVersion: "1",
          runtime: "test",
          adapterClass: "product",
          modelSha256: "text-sha",
          config: {},
        },
        metrics: { audioMs: 0, computeMs: 0 },
        ...answer(request),
      });
    },
  };
  return { engine, asked, events };
}

const request = (seconds: number, speech?: AsrRequest["speech"]): AsrRequest => ({
  id: "attempt-1-1",
  samples: new Int16Array(seconds * 16_000),
  sampleRate: 16_000,
  speakers: true,
  timestamps: true,
  ...(speech === undefined ? {} : { speech }),
});

const light = (
  text: AsrEngine,
  turns: VoiceTurn[],
  { dedicated = true, diarize }: { dedicated?: boolean; diarize?: Diarize } = {},
) =>
  createLightEngine({
    manifest: lightManifest(PARAKEET_MANIFEST),
    text,
    diarize: diarize ?? (() => Promise.resolve(turns)),
    diarizerSha256: "diarizer-sha",
    dedicated,
    textSha256: "text-sha",
    resources: LIGHT_QWEN3_RESOURCES,
  });

describe("the light engine", () => {
  it("transcribes each voice's piece of speech alone and gives it that voice", async () => {
    const { engine, asked } = fakeText();
    const result = await light(engine, [turn("1", 0, 4), turn("0", 4, 10)]).transcribe(
      request(12, [{ startSec: 0, endSec: 10 }]),
    );
    expect(asked.map((r) => [r.speakers, r.timestamps])).toEqual([
      [false, false],
      [false, false],
    ]);
    expect(result.segments.map((s) => [s.speaker, s.startSec, s.endSec])).toEqual([
      [0, 0, 4],
      [1, 4, 10],
    ]);
    expect(result.segments.every((s) => s.tokens.length === 0)).toBe(true);
    expect(result.text).toBe("piece of 4.0 s piece of 6.0 s");
    expect(result.provenance).toMatchObject({
      engineId: "light-parakeet-tdt-0.6b-v3",
      modelSha256: "text-sha",
      config: { diarizer: "diarizer-sha" },
    });
  });

  it("keeps silence out, cuts a long piece in parts, and drops empty text", async () => {
    const { engine, asked } = fakeText((r) => (r.samples.length < 16_000 ? { text: " " } : {}));
    const result = await light(engine, [turn("0", 0, 300)]).transcribe(
      request(300, [
        { startSec: 10, endSec: 260 },
        { startSec: 270, endSec: 270.5 },
      ]),
    );
    // 250 s in three parts of 83.3 s; the half second gives no text.
    expect(asked).toHaveLength(4);
    expect(result.segments).toHaveLength(3);
    expect(result.segments[0]?.startSec).toBeCloseTo(10);
  });

  it("gives back a model limit, so the request is halved and nothing truncated is kept", async () => {
    const { engine } = fakeText(() => ({ stop: "model_limit" }));
    const result = await light(engine, [turn("0", 0, 5)]).transcribe(request(5));
    expect(result.stop).toBe("model_limit");
    expect(result.segments).toEqual([]);
  });

  it("names speakers, no word times, and the light id the badge reads", () => {
    const { engine } = fakeText();
    const made = light(engine, []);
    expect(made.pid()).toBeUndefined();
    expect(made.capabilities).toMatchObject({ nativeSpeakers: true, wordTimestamps: false });
    // The episode's « Légère » badge reads this prefix.
    expect(made.manifest.id).toBe("light-parakeet-tdt-0.6b-v3");
  });
});

describe("which light transcription a Mac gets", () => {
  it("writes with Qwen3-ASR from 16 GB, with Parakeet below", () => {
    // A 16 GB Mac reports a little under 16 GiB.
    expect(lightTextFor(15.9 * 1024 ** 3)).toBe("qwen3");
    expect(lightTextFor(8 * 1024 ** 3)).toBe("parakeet");
    expect(lightArtifactsFor(16 * 1024 ** 3)[0]).toBe(LIGHT_ASR_ARTIFACT);
    expect(lightArtifactsFor(8 * 1024 ** 3)[0]).toBe(PARAKEET_ARTIFACT);
  });
});

describe("the light engine's cycle", () => {
  /** Every sample of `request` the text engine was given, counted. */
  const sent = (asked: AsrRequest[]) => asked.reduce((sum, r) => sum + r.samples.length, 0);

  it("gives every sample of a region to the text engine, a short turn at its start or end", async () => {
    for (const turns of [
      [turn("a", 0, 0.15), turn("b", 0.15, 2)],
      [turn("a", 0, 1.85), turn("b", 1.85, 2)],
    ]) {
      const { engine, asked } = fakeText();
      await light(engine, turns).transcribe(request(2, [{ startSec: 0, endSec: 2 }]));
      expect(sent(asked)).toBe(32_000);
    }
  });

  it("starts Qwen3-ASR only after the diarization, and stops it before the next one", async () => {
    const { engine, events } = fakeText();
    let pidDuring: number | undefined;
    const made = light(engine, [turn("0", 0, 4)], {
      diarize: (_samples, options) => {
        events.push("diarize");
        options?.onPid?.(7);
        pidDuring = made.pid();
        options?.onPid?.(undefined);
        return Promise.resolve([turn("0", 0, 4)]);
      },
    });
    await made.load();
    expect(engine.state()).toBe("absent");
    expect(made.state()).toBe("ready");
    await made.transcribe(request(4));
    await made.transcribe(request(4));
    expect(events).toEqual([
      "diarize",
      "text.load",
      "text.transcribe",
      "text.unload",
      "diarize",
      "text.load",
      "text.transcribe",
    ]);
    // The diarizer's process is the one core samples while it runs.
    expect(pidDuring).toBe(7);
    expect(made.pid()).toBe(42);
  });

  it("stops its whole request on unload: the diarizer gone first, the text engine never started", async () => {
    const { engine, events } = fakeText();
    let exited = false;
    const made = light(engine, [], {
      diarize: (_samples, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () =>
            // Its process takes a moment to exit; the request settles after.
            setTimeout(() => {
              exited = true;
              reject(new Error("cancelled"));
            }, 20),
          );
        }),
    });
    const running = made.transcribe(request(4)).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(made.state()).toBe("busy");
    await made.unload();
    expect(exited).toBe(true);
    expect(await running).toBeInstanceOf(Error);
    expect(made.state()).toBe("absent");
    expect(events).not.toContain("text.transcribe");
    expect(engine.state()).toBe("absent");
  });

  it("holds a shared worker as its own: absent until it takes it, absent once it gave it back", async () => {
    // Parakeet's worker, warm for near-live text.
    const { engine } = fakeText(() => ({}), { warm: true });
    const made = light(engine, [turn("0", 0, 4)], { dedicated: false });
    expect(made.state()).toBe("absent");
    await made.transcribe(request(4));
    expect(made.state()).toBe("ready");
    await made.unload();
    expect(made.state()).toBe("absent");
  });

  it("is never beside the journal's model, with Qwen3-ASR or Parakeet", () => {
    expect(LIGHT_QWEN3_RESOURCES.exclusive).toBe(true);
    expect(LIGHT_PARAKEET_RESOURCES.exclusive).toBe(true);
    // Each Qwen3-ASR request starts its worker again: no trace runs on it.
    expect(LIGHT_QWEN3_RESOURCES.tracesWhenWarm).toBe(false);
  });
});

describe("the light engine's unload", () => {
  it("says it is unloading, with the worker's pid, until the worker is gone, one unload for all", async () => {
    let exit = () => undefined as void;
    const unloadGate = new Promise<void>((resolve) => (exit = resolve));
    const { engine, events } = fakeText(() => ({}), { unloadGate });
    const made = light(engine, [turn("0", 0, 4)]);
    await made.transcribe(request(4));
    const first = made.unload();
    const second = made.unload();
    expect(made.state()).toBe("unloading");
    expect(made.pid()).toBe(42);
    exit();
    await Promise.all([first, second]);
    expect(events.filter((event) => event === "text.unload")).toHaveLength(1);
    expect(made.state()).toBe("absent");
    expect(made.pid()).toBeUndefined();
  });

  it("never takes the hold back with a load that began before an unload", async () => {
    let loaded = () => undefined as void;
    const loadGate = new Promise<void>((resolve) => (loaded = resolve));
    const { engine } = fakeText(() => ({}), { loadGate, warm: true });
    const made = light(engine, [turn("0", 0, 4)], { dedicated: false });
    const loading = made.load().then(
      () => "loaded",
      () => "refused",
    );
    const unloading = made.unload();
    loaded();
    await unloading;
    expect(await loading).toBe("refused");
    expect(made.state()).toBe("absent");
  });
});

describe("speechDiarizer", () => {
  /**
   * Waits for `ready`, failing past a generous deadline: long before the test
   * timeout, so a failure still runs `finally` and stops what the test started.
   */
  async function until(ready: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 15_000;
    while (!ready()) {
      if (Date.now() > deadline) throw new Error(`never: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  it("settles a stopped request when a process it left keeps writing, and closes the pipes on it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sondine-diarizer-"));
    const pidFile = join(dir, "writer.pid");
    const outClosed = join(dir, "stdout-closed");
    const errClosed = join(dir, "stderr-closed");
    const controller = new AbortController();
    let writer: number | undefined;
    try {
      // Killed, the process exits at once; the one it left writes on its stdout
      // and its stderr for 30 s, far past any wait here. It ignores SIGPIPE, so
      // a write on a closed pipe fails instead of killing it: it leaves a mark
      // for that pipe, and ends once both are closed. No duration is measured:
      // without the bound the request settles only when that writer ends, and
      // a pipe left open never gets its mark; either way the test fails.
      const binary = join(dir, "speech");
      writeFileSync(
        binary,
        `#!/bin/sh\nsh -c 'trap "" PIPE; echo $$ > "${pidFile}"; out=1; err=1; i=0; while [ $i -lt 600 ] && [ $((out + err)) -gt 0 ]; do if [ $out = 1 ]; then echo x || { touch "${outClosed}"; out=0; }; fi; if [ $err = 1 ]; then echo y >&2 || { touch "${errClosed}"; err=0; }; fi; sleep 0.05; i=$((i+1)); done' &\ncat >/dev/null\nexec sleep 30\n`,
      );
      chmodSync(binary, 0o755);
      const model = {
        artifactId: "diarizer",
        version: "1",
        dir,
        path: join(dir, "model.gguf"),
        sizeBytes: 0,
        sha256: "",
        licenseId: "test",
      };
      const turns = speechDiarizer(binary, model, { closeGraceMs: 100 })(new Int16Array(16_000), {
        signal: controller.signal,
      });
      // Stopped once the writer runs, which the pid file says.
      await until(
        () => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim() !== "",
        "the writer started",
      );
      writer = Number(readFileSync(pidFile, "utf8"));
      controller.abort();
      // Settled by the bound, while the writer still holds the pipes open.
      let settled = false;
      const outcome = turns.then(
        () => "resolved",
        (error: unknown) => error,
      );
      void outcome.finally(() => (settled = true));
      await until(() => settled, "the request settled");
      expect(await outcome).toMatchObject({ code: "cancelled" });
      // Then both pipes are closed on it: its next write on each fails, and it says so.
      await until(() => existsSync(outClosed), "stdout closed on the writer");
      await until(() => existsSync(errClosed), "stderr closed on the writer");
    } finally {
      // Stops the fake diarizer even if the test failed before its abort.
      controller.abort();
      // Only the writer this test started, by its own pid.
      try {
        if (writer !== undefined) process.kill(writer, "SIGKILL");
      } catch {
        // Already gone.
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});
