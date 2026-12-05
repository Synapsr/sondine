import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_ASK_PROBLEM,
  ANTIGRAVITY_RECOMMENDED_MODEL,
  antigravityModels,
  antigravitySupported,
  createAntigravityProvider,
} from "./antigravity-detect.ts";
import type { Confine } from "./processes.ts";

// Antigravity's detection against test/fake-agy.ts: its version, then
// `agy models` through the confinement given (here one that counts its runs).

const fake = resolve(import.meta.dirname, "../../test/fake-agy.ts");
let dir: string;
let launcher: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sondine-agy-detect-test-"));
  launcher = join(dir, "agy");
  writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(launcher, 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const provider = (env: Record<string, string>, confine?: Confine) =>
  createAntigravityProvider({
    locate: async () => ({
      executable: launcher,
      env: { PATH: process.env["PATH"] ?? "", HOME: dir, ...env },
    }),
    detectDirectory: dir,
    detectTimeoutMs: 5_000,
    ...(confine === undefined ? {} : { confine }),
  });

describe("Antigravity's detection", () => {
  it("reads `agy models`, one id and name a line, the measured model recommended", () => {
    expect(
      antigravityModels(
        "gemini-4-neon-high\tGemini 4 Neon (High)\nFetching…\n\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n",
      ),
    ).toEqual([
      expect.objectContaining({
        id: "gemini-4-neon-high",
        name: "Gemini 4 Neon (High)",
        efforts: [],
        recommendation: "recommended",
      }),
      expect.objectContaining({ id: "claude-opus-5-5-low", recommendation: null }),
    ]);
    expect(ANTIGRAVITY_RECOMMENDED_MODEL).toBe("gemini-4-neon-high");
  });

  it("uses the version it was measured with, or newer", () => {
    expect(antigravitySupported("1.5.16")).toBe(true);
    expect(antigravitySupported("1.6.0")).toBe(true);
    expect(antigravitySupported("1.5.15")).toBe(false);
    expect(antigravitySupported(null)).toBe(false);
  });

  it("is ready with the models it lists, asked through the confinement, and offers no « Demander » yet", async () => {
    let confined = 0;
    let released = 0;
    const status = await provider({}, ({ executable, args, env }) => {
      confined += 1;
      expect(args).toEqual(["models"]);
      return { executable, args, env, release: () => (released += 1) };
    }).detect();
    expect(status).toMatchObject({
      provider: "antigravity",
      name: "Antigravity",
      state: "ready",
      version: "1.5.16",
      askProblem: ANTIGRAVITY_ASK_PROBLEM,
    });
    expect(status.models.map((model) => model.id)).toEqual([
      "gemini-4-neon-high",
      "gemini-4-neon-low",
    ]);
    expect([confined, released]).toEqual([1, 1]);
  });

  it("starts nothing once cancelled while its confinement was made, and gives it back", async () => {
    const mark = join(dir, "models-asked");
    const cancel = new AbortController();
    let released = 0;
    const status = await provider({ FAKE_AGY_MARK: mark }, async ({ executable, args, env }) => {
      cancel.abort();
      return { executable, args, env, release: () => (released += 1) };
    }).detect(cancel.signal);
    expect(status.state).toBe("failed");
    expect(existsSync(mark)).toBe(false);
    expect(released).toBe(1);
  });

  it("says when nobody is signed in", async () => {
    expect((await provider({ FAKE_AGY_MODE: "signed-out" }).detect()).state).toBe("signed-out");
  });

  it("refuses an older version, without asking it for its models", async () => {
    let confined = 0;
    const status = await provider({ FAKE_AGY_VERSION: "1.5.10" }, (command) => {
      confined += 1;
      return command;
    }).detect();
    expect(status.state).toBe("unsupported");
    expect(confined).toBe(0);
  });

  it("says when agy is not installed", async () => {
    const missing = createAntigravityProvider({
      locate: async () => ({ executable: null, env: {} }),
    });
    expect((await missing.detect()).state).toBe("missing");
  });

  it("opens no discussion: « Demander » comes in a later change", () => {
    expect(() =>
      provider({}).open(
        { model: "m", effort: null, instructions: "", tools: null, workingDirectory: dir },
        () => undefined,
      ),
    ).toThrow(ANTIGRAVITY_ASK_PROBLEM);
  });
});
