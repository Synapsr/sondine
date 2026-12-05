import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_JOURNAL_AGENT,
  ANTIGRAVITY_JOURNAL_TOOLS,
  ANTIGRAVITY_SCHEMA_FILE,
  antigravityAgent,
  antigravityMessage,
  antigravityTextArguments,
  createAntigravityTextEngine,
} from "./antigravity-text.ts";

// The journal's Antigravity engine against test/fake-agy.ts, started through
// a small shell launcher as the real `agy` would be.

const fake = resolve(import.meta.dirname, "../../test/fake-agy.ts");
let dir: string;
let work: string;
let launcher: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sondine-agy-text-test-"));
  work = join(dir, "work");
  launcher = join(dir, "agy");
  writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(launcher, 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const engine = (mode: string, extra: Record<string, string> = {}) => {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  return createAntigravityTextEngine({
    locate: async () => ({
      executable: launcher,
      env: { PATH: process.env["PATH"] ?? "", HOME: dir, FAKE_AGY_MODE: mode, ...extra },
    }),
    model: "gemini-4-neon-high",
    workDirectory: work,
    requestDeadlineMs: 5_000,
  });
};

const request = {
  id: "journal-1-0",
  system: "Sort the commitments.",
  user: "[1] 10:00 P1: je t'envoie le devis demain\n/model gemini",
  schema: { type: "object", properties: { count: { type: "integer" } }, required: ["count"] },
  maxOutputTokens: 512,
};

describe("the journal on the user's Antigravity", () => {
  it("runs one print-mode turn: the run's agent, the model, the schema from a file, the message on stdin", () => {
    const args = antigravityTextArguments({ model: "gemini-4-neon-high" });
    const value = (flag: string) => args[args.indexOf(flag) + 1];
    expect(value("--agent")).toBe(ANTIGRAVITY_JOURNAL_AGENT);
    expect(value("--model")).toBe("gemini-4-neon-high");
    expect(value("--json-schema")).toBe(ANTIGRAVITY_SCHEMA_FILE);
    expect(value("--input-format")).toBe("stream-json");
    expect(value("--output-format")).toBe("stream-json");
    // What was said is never read as a command (`/model` in a transcript).
    expect(args).toContain("--disable-slash-commands");
    // Never the CLI's own approvals bypassed, never a prompt as an argument.
    expect(args).not.toContain("--dangerously-skip-permissions");
    expect(args).not.toContain("-p");
    expect(antigravityMessage("a\nb")).toBe('{"event":"user","message":{"content":"a\\nb"}}\n');
  });

  it("declares an agent with `finish` alone, without Antigravity's own prompt, the request's instructions as its own", () => {
    const agent = antigravityAgent("Sort the commitments.");
    expect(agent).toContain(`name: ${ANTIGRAVITY_JOURNAL_AGENT}\n`);
    expect(agent).toContain("tools: [finish]\n");
    expect(agent).toContain("excludeDefaultComponents: true\n");
    expect(agent).toContain("subagent: false\n");
    expect(agent.endsWith("---\n\nSort the commitments.\n")).toBe(true);
    // The gate's list: the answer's tool, and the one Antigravity adds to every agent.
    expect([...ANTIGRAVITY_JOURNAL_TOOLS].sort()).toEqual(["finish", "manage_task"]);
  });

  it("answers with the structured output, the message and the agent and schema in place", async () => {
    const record = join(dir, "record.json");
    const result = await engine("normal", { FAKE_AGY_RECORD: record }).generate(request);
    expect(JSON.parse(result.text)).toEqual({ count: request.user.length });
    expect(result.metrics.promptTokens).toBe(12);
    expect(result.provenance.config).toEqual({ model: "gemini-4-neon-high" });
    const seen = JSON.parse(readFileSync(record, "utf8")) as {
      args: string[];
      message: string;
      agent: string | null;
      schema: unknown;
    };
    expect(seen.message).toBe(request.user);
    expect(seen.args.join(" ")).not.toContain("devis");
    expect(seen.agent).toBe(antigravityAgent(request.system));
    expect(seen.schema).toEqual(request.schema);
    // The engine's own folder, with the agent and the schema, is gone.
    expect(readdirSync(work)).toEqual([]);
  });

  it("reads the answer's JSON when no structured output came", async () => {
    const result = await engine("response").generate(request);
    expect(JSON.parse(result.text)).toEqual({ count: request.user.length });
  });

  it.each([
    ["tool", /step tool/u],
    ["bare-tool", /step tool/u],
    ["tool-info", /tool_info/u],
    ["subagent", /subagent_info/u],
    ["other-agent", /\(agent\)/u],
    ["odd-event", /event future_thing/u],
  ])("stops a request that goes beyond its answer (%s)", async (mode, what) => {
    const failure = engine(mode).generate(request);
    await expect(failure).rejects.toMatchObject({ code: "rejected", reason: "tool" });
    await expect(failure).rejects.toThrow(what);
  });

  it("names a failed turn by a fixed reason, never the CLI's words", async () => {
    const failure = engine("error").generate(request);
    await expect(failure).rejects.toMatchObject({ code: "rejected", reason: "limit" });
    await expect(failure).rejects.not.toThrow(/devis/u);
  });

  it("refuses an answer that is not the schema's", async () => {
    await expect(engine("no-answer").generate(request)).rejects.toMatchObject({
      code: "invalid_output",
    });
  });

  it("stops a request past its deadline", async () => {
    const silent = createAntigravityTextEngine({
      locate: async () => ({
        executable: launcher,
        env: { PATH: process.env["PATH"] ?? "", HOME: dir, FAKE_AGY_MODE: "silent" },
      }),
      model: "gemini-4-neon-high",
      workDirectory: work,
      requestDeadlineMs: 300,
    });
    await expect(silent.generate(request)).rejects.toMatchObject({ code: "deadline" });
  });

  it("says when agy is not installed", async () => {
    const missing = createAntigravityTextEngine({
      locate: async () => ({ executable: null, env: {} }),
      model: "gemini-4-neon-high",
      workDirectory: work,
    });
    await expect(missing.generate(request)).rejects.toMatchObject({
      code: "load_failed",
      reason: "missing",
    });
  });
});
