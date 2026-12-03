import { describe, expect, it } from "vitest";
import type { AsrEngine, AsrRequest, AsrResult } from "./contract.ts";
import { LIGHT_QWEN3_RESOURCES, lightArtifactsFor, lightTextFor } from "./light-engines.ts";
import {
  createLightEngine,
  lightManifest,
  parseDiarization,
  splitAtVoices,
  waveFile,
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

/** A text engine that answers each piece with its length, or with `limit` once asked. */
function fakeText(answer: (request: AsrRequest) => Partial<AsrResult> = () => ({})) {
  const asked: AsrRequest[] = [];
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
    state: () => "ready",
    pid: () => 42,
    load: () => Promise.resolve({ loadMs: 0 }),
    unload: () => Promise.resolve(),
    transcribe: (request) => {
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
  return { engine, asked };
}

const request = (seconds: number, speech?: AsrRequest["speech"]): AsrRequest => ({
  id: "attempt-1-1",
  samples: new Int16Array(seconds * 16_000),
  sampleRate: 16_000,
  speakers: true,
  timestamps: true,
  ...(speech === undefined ? {} : { speech }),
});

const light = (text: AsrEngine, turns: VoiceTurn[]) =>
  createLightEngine({
    manifest: lightManifest(PARAKEET_MANIFEST),
    text,
    diarize: () => Promise.resolve(turns),
    diarizerSha256: "diarizer-sha",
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

  it("is resident as its text engine is", () => {
    const { engine } = fakeText();
    const made = light(engine, []);
    expect(made.pid()).toBe(42);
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
