import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AsrResult } from "../contract.ts";
import { READABLE_MODEL_ARTIFACT, READABLE_VOCABULARY_ARTIFACT } from "../models/catalog.ts";
import {
  makeReadable,
  normalizedWord,
  READABLE_REASON,
  readableRequest,
  readableTimeoutMs,
  withReadableWords,
  type ReadableFiles,
} from "./readable.ts";

// The pass against test/fake-readable.ts, which answers as sondine-readable
// does. No model runs.

const fake = resolve(import.meta.dirname, "../../test/fake-readable.ts");
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sondine-readable-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const installed = (artifact: typeof READABLE_MODEL_ARTIFACT) => ({
  artifactId: artifact.artifactId,
  version: artifact.version,
  dir,
  path: join(dir, artifact.fileName),
  sizeBytes: artifact.sizeBytes,
  sha256: artifact.sha256,
  licenseId: artifact.license.id,
});

function files(scenario: string, extra: readonly string[] = []): ReadableFiles & { log: string } {
  const log = join(dir, `${scenario}-${Math.random().toString(36).slice(2)}.jsonl`);
  return {
    binary: process.execPath,
    executableArgs: [fake, "--scenario", scenario, "--log", log, ...extra],
    model: installed(READABLE_MODEL_ARTIFACT),
    vocabulary: installed(READABLE_VOCABULARY_ARTIFACT),
    log,
  };
}

/** Two voices, as DiCoW's worker writes them: a segment's first word without its space. */
const dicow = (): AsrResult => ({
  requestId: "r",
  text: "bonjour à tous ça va",
  stop: "complete",
  segments: [
    {
      startSec: 0,
      endSec: 1.5,
      text: "bonjour à tous",
      speaker: 0,
      tokens: [
        { startSec: 0, endSec: 0.5, text: "bonjour" },
        { startSec: 0.5, endSec: 0.7, text: " à" },
        { startSec: 0.7, endSec: 1.5, text: " tous" },
      ],
    },
    {
      startSec: 2,
      endSec: 3,
      text: "ça va",
      speaker: 1,
      tokens: [
        { startSec: 2, endSec: 2.4, text: "ça" },
        { startSec: 2.4, endSec: 3, text: " va" },
      ],
    },
  ],
  languages: ["fr"],
  provenance: {
    engineId: "dicow-v3.3-large-nemotron-diar",
    engineVersion: "1",
    runtime: "sondine-dicow-worker 1 (whisper.cpp 1.8.3)",
    adapterClass: "product",
    modelSha256: "0".repeat(64),
    config: { guardRetried: 0 },
  },
  metrics: { audioMs: 3_000, computeMs: 900 },
});

const options = { language: "fr", signal: new AbortController().signal };
const lines = (log: string) =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { argv: string[]; request: unknown })
    : [];

/** An answer of `sondine-readable` with these words. */
const answer = (words: string[][]) =>
  JSON.stringify({ checked: true, segments: words.map((each) => ({ words: each })) });

describe("DiCoW's capitals and punctuation", () => {
  it("writes them over the same words, each timed word keeping its time", async () => {
    const given = files("write");
    const before = dicow();
    const result = await makeReadable(before, { ...options, files: given });
    expect(result.text).toBe("Bonjour à tous. Ça va.");
    expect(result.segments.map((segment) => segment.text)).toEqual(["Bonjour à tous.", "Ça va."]);
    expect(result.segments[0]?.tokens).toEqual([
      { startSec: 0, endSec: 0.5, text: "Bonjour" },
      { startSec: 0.5, endSec: 0.7, text: " à" },
      { startSec: 0.7, endSec: 1.5, text: " tous." },
    ]);
    // Everything but the texts is DiCoW's.
    expect(
      result.segments.map(({ startSec, endSec, speaker, tokens }) => ({
        startSec,
        endSec,
        speaker,
        tokens: tokens.map(({ startSec: start, endSec: end }) => [start, end]),
      })),
    ).toEqual(
      before.segments.map(({ startSec, endSec, speaker, tokens }) => ({
        startSec,
        endSec,
        speaker,
        tokens: tokens.map(({ startSec: start, endSec: end }) => [start, end]),
      })),
    );
    expect(result.provenance.runtime).toBe(
      "sondine-dicow-worker 1 (whisper.cpp 1.8.3), readable large",
    );
    expect(result.provenance.config).toEqual({ guardRetried: 0 });
    const [line] = lines(given.log);
    expect(line?.argv.slice(-6)).toEqual([
      "--size",
      "large",
      "--model",
      join(dir, "q8.onnx"),
      "--vocabulary",
      join(dir, "sp.model"),
    ]);
    expect(line?.request).toEqual({
      language: "fr",
      segments: [
        { speaker: 0, start: 0, end: 1.5, words: ["bonjour", "à", "tous"] },
        { speaker: 1, start: 2, end: 3, words: ["ça", "va"] },
      ],
    });
  });

  it("starts nothing without its files, outside its languages, or without a word", async () => {
    const given = files("write");
    const runtime = async (result: AsrResult, language: string | undefined, with_ = true) =>
      (await makeReadable(result, { ...options, language, files: with_ ? given : null })).provenance
        .runtime;
    expect(await runtime(dicow(), "fr", false)).toMatch(/, readable missing$/u);
    expect(await runtime(dicow(), "ja")).toMatch(/, readable skipped$/u);
    expect(await runtime(dicow(), undefined)).toMatch(/, readable skipped$/u);
    expect(await runtime({ ...dicow(), text: "", segments: [] }, "fr")).toMatch(
      /, readable skipped$/u,
    );
    expect(lines(given.log)).toEqual([]);
  });

  it("keeps DiCoW's text when the helper fails, and says why in a closed list", async () => {
    const failed = async (
      scenario: string,
      extra?: Partial<Parameters<typeof makeReadable>[1]>,
    ) => {
      const result = await makeReadable(dicow(), { ...options, files: files(scenario), ...extra });
      expect(result.text).toBe(dicow().text);
      expect(result.segments).toEqual(dicow().segments);
      expect(result.provenance.runtime).toMatch(/, readable failed$/u);
      const reason = result.provenance.config["readableReason"];
      expect(String(reason)).toMatch(READABLE_REASON);
      return reason;
    };
    expect(await failed("unchecked")).toBe("words-changed");
    expect(await failed("change")).toBe("words-changed");
    expect(await failed("garbage")).toBe("bad-answer");
    expect(await failed("exit")).toBe("exit-1");
    expect(await failed("hang", { timeoutMs: 300 })).toBe("timeout");
    expect(
      await failed("write", {
        files: { ...files("write"), binary: join(dir, "no-such-helper") },
      }),
    ).toBe("spawn");
  });

  it("starts a helper that died within 5 s once more, and says it took two", async () => {
    const marker = join(dir, "crashed-once");
    const given = files("crash-once", ["--marker", marker]);
    const result = await makeReadable(dicow(), { ...options, files: given });
    expect(result.text).toBe("Bonjour à tous. Ça va.");
    expect(result.provenance.runtime).toMatch(/, readable large$/u);
    expect(result.provenance.config["readableReason"]).toBe("exit-3");
    // Two processes, the second the last.
    expect(lines(given.log)).toHaveLength(2);
  });

  it("tries a helper that always dies twice, and one that died late once", async () => {
    const always = files("exit");
    await makeReadable(dicow(), { ...options, files: always });
    expect(lines(always.log)).toHaveLength(2);
    const late = files("exit");
    const result = await makeReadable(dicow(), { ...options, files: late, retryMs: 0 });
    expect(result.provenance.config["readableReason"]).toBe("exit-1");
    expect(lines(late.log)).toHaveLength(1);
  });

  it("is stopped with its request, and rejects as cancelled", async () => {
    const controller = new AbortController();
    const pids: (number | undefined)[] = [];
    const running = makeReadable(dicow(), {
      ...options,
      files: files("hang"),
      signal: controller.signal,
      onPid: (pid) => pids.push(pid),
    });
    await new Promise((done) => setTimeout(done, 200));
    controller.abort();
    await expect(running).rejects.toMatchObject({ code: "cancelled" });
    expect(pids[0]).toBeTypeOf("number");
    expect(pids.at(-1)).toBeUndefined();
  });

  it("runs only after what it waits for, and sends nothing when the timed words do not line up", async () => {
    const order: string[] = [];
    const given = files("write");
    await makeReadable(dicow(), {
      ...options,
      files: given,
      beforeRun: async () => {
        order.push(`worker gone, ${lines(given.log).length} run`);
      },
    });
    expect(order).toEqual(["worker gone, 0 run"]);
    const broken = dicow();
    const result = await makeReadable(
      {
        ...broken,
        segments: broken.segments.map((segment, i) =>
          i === 0 ? { ...segment, text: "bonjour à" } : segment,
        ),
      },
      { ...options, files: given },
    );
    expect(result.provenance.config["readableReason"]).toBe("tokens-mismatch");
    expect(lines(given.log)).toHaveLength(1);
  });

  it("checks each word again: marks and case may change, never a letter", () => {
    expect(normalizedWord("Bonjour,")).toBe("bonjour");
    expect(normalizedWord("¿Qué?")).toBe("qué");
    expect(normalizedWord("3.5")).toBe("3.5");
    expect(normalizedWord("faire ?")).toBe("faire");
    const result = dicow();
    expect(
      withReadableWords(
        result,
        answer([
          ["Bonjour", "à", "tous."],
          ["Ça", "va ?"],
        ]),
      ).text,
    ).toBe("Bonjour à tous. Ça va ?");
    expect(() =>
      withReadableWords(
        result,
        answer([
          ["Bonjour", "a", "tous"],
          ["ça", "va"],
        ]),
      ),
    ).toThrow(/words-changed/u);
    expect(() =>
      withReadableWords(
        result,
        answer([
          ["Bonjour", "à"],
          ["ça", "va"],
        ]),
      ),
    ).toThrow(/words-changed/u);
    expect(() => withReadableWords(result, answer([["Bonjour", "à", "tous"]]))).toThrow(
      /bad-answer/u,
    );
    expect(JSON.parse(readableRequest(result, "fr"))).toMatchObject({ language: "fr" });
  });

  it("glues a word to the one before when the pass joined them with a hyphen, each keeping its time", () => {
    expect(normalizedWord("peut-")).toBe("peut");
    expect(normalizedWord("peut-être")).toBe("peut-être");
    const tokens = [
      { startSec: 0, endSec: 0.3, text: "il" },
      { startSec: 0.3, endSec: 0.5, text: " est" },
      { startSec: 0.5, endSec: 0.8, text: " peut" },
      { startSec: 0.8, endSec: 1.1, text: " être" },
      { startSec: 1.1, endSec: 1.5, text: " là" },
    ];
    const before: AsrResult = {
      ...dicow(),
      text: "il est peut être là",
      segments: [{ startSec: 0, endSec: 1.5, text: "il est peut être là", speaker: 0, tokens }],
    };
    const written = withReadableWords(before, answer([["Il", "est", "peut-", "être", "là."]]));
    expect(written.text).toBe("Il est peut-être là.");
    expect(written.segments[0]?.tokens).toEqual([
      { startSec: 0, endSec: 0.3, text: "Il" },
      { startSec: 0.3, endSec: 0.5, text: " est" },
      { startSec: 0.5, endSec: 0.8, text: " peut-" },
      { startSec: 0.8, endSec: 1.1, text: "être" },
      { startSec: 1.1, endSec: 1.5, text: " là." },
    ]);
    // A hyphen the engine wrote itself joins nothing new; one more letter is still a changed word.
    const own: AsrResult = {
      ...before,
      text: "particu- lier",
      segments: [
        {
          startSec: 0,
          endSec: 1,
          text: "particu- lier",
          speaker: 0,
          tokens: [
            { startSec: 0, endSec: 0.5, text: "particu-" },
            { startSec: 0.5, endSec: 1, text: " lier" },
          ],
        },
      ],
    };
    expect(withReadableWords(own, answer([["Particu-", "lier."]])).text).toBe("Particu- lier.");
    expect(() =>
      withReadableWords(before, answer([["Il", "est", "peut-", "-être", "là."]])),
    ).toThrow(/words-changed/u);
  });

  it("gives a long conversation more time, from half a minute", () => {
    expect(readableTimeoutMs(0)).toBe(30_000);
    expect(readableTimeoutMs(55 * 60)).toBe(195_000);
  });
});
