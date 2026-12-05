import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CODEX_LOCKED_ARGUMENTS } from "./codex.ts";
import { CODEX_SCHEMA_FILE, codexTextArguments, createCodexTextEngine } from "./codex-text.ts";

// The journal's Codex engine against test/fake-codex.ts, started through a
// small shell launcher as the real `codex` would be.

const fake = resolve(import.meta.dirname, "../../test/fake-codex.ts");
let dir: string;
let work: string;
let launcher: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sondine-codex-text-test-"));
  work = join(dir, "work");
  launcher = join(dir, "codex");
  writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(launcher, 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const engine = (mode: string, extra: Record<string, string> = {}) => {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  return createCodexTextEngine({
    locate: async () => ({
      executable: launcher,
      env: { PATH: process.env["PATH"] ?? "", HOME: dir, FAKE_CODEX_MODE: mode, ...extra },
    }),
    model: "gpt-5.5",
    effort: "low",
    workDirectory: work,
    requestDeadlineMs: 5_000,
  });
};

const request = {
  id: "journal-1-0",
  system: "Sort the commitments.",
  user: "[1] 10:00 P1: je t'envoie le devis demain",
  schema: { type: "object", properties: { count: { type: "integer" } } },
  maxOutputTokens: 512,
};

describe("the journal on the user's Codex", () => {
  it("runs the CLI locked, the instructions as the developer's, the schema from a file, the message on stdin", () => {
    const args = codexTextArguments({ model: "gpt-5.5", effort: "low" }, request);
    expect(args.slice(0, CODEX_LOCKED_ARGUMENTS.length)).toEqual([...CODEX_LOCKED_ARGUMENTS]);
    const value = (flag: string) => args[args.indexOf(flag) + 1];
    expect(value("-m")).toBe("gpt-5.5");
    expect(args).toContain('model_reasoning_effort="low"');
    expect(args).toContain('developer_instructions="Sort the commitments."');
    expect(value("--output-schema")).toBe(CODEX_SCHEMA_FILE);
    expect(args.at(-1)).toBe("-");
    // No session kept, none of the user's configuration, no tool, no memory.
    for (const flag of ["--ephemeral", "--ignore-user-config", "--skip-git-repo-check"]) {
      expect(args).toContain(flag);
    }
    for (const feature of ["shell_tool", "unified_exec", "view_image", "memories"]) {
      expect(args.join(" ")).toContain(`--disable ${feature}`);
    }
    expect(args).toContain("memories.use_memories=false");
    // No sub-agents, which a model's metadata asks for whatever `--disable multi_agent`.
    expect(args).toContain("agents.enabled=false");
    expect(args).toContain("features.multi_agent_v2.disable_native_tools=true");
    // What was said goes as the message, never as an argument.
    expect(args.join(" ")).not.toContain("devis");
    expect(codexTextArguments({ model: "gpt-5.5", effort: null }, request).join(" ")).not.toContain(
      "model_reasoning_effort",
    );
  });

  it("answers with the structured output and its tokens, the schema read from the run's folder, removed after", async () => {
    const record = join(dir, "record.json");
    const result = await engine("normal", { FAKE_CODEX_RECORD: record }).generate(request);
    expect(JSON.parse(result.text)).toEqual({ count: request.user.length });
    expect(result.stop).toBe("complete");
    expect(result.metrics).toMatchObject({ promptTokens: 42, outputTokens: 7 });
    expect(result.provenance.config).toEqual({ model: "gpt-5.5", effort: "low" });
    const recorded = JSON.parse(readFileSync(record, "utf8")) as {
      cwd: string;
      schema: unknown;
      inputLength: number;
    };
    expect(recorded.schema).toEqual(request.schema);
    expect(recorded.inputLength).toBe(request.user.length);
    // A folder of its own inside the engine's, gone with its schema.
    expect(realpathSync(join(recorded.cwd, ".."))).toBe(realpathSync(work));
    expect(existsSync(recorded.cwd)).toBe(false);
    expect(readdirSync(work)).toEqual([]);
  });

  it("stops a request at a command, an item or an event of a kind not known, and names the kind", async () => {
    const named = {
      command: "item command_execution",
      "unknown-item": "item future_tool",
      "unknown-event": "event thread.mystery",
    };
    for (const [mode, kind] of Object.entries(named)) {
      await expect(engine(mode).generate(request)).rejects.toMatchObject({
        code: "rejected",
        reason: "tool",
        message: `codex went beyond the request (${kind})`,
      });
    }
  });

  it("lets Codex's notices through, counted by kind, their text never kept", async () => {
    const counts: Record<string, number>[] = [];
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true });
    const warned = createCodexTextEngine({
      locate: async () => ({
        executable: launcher,
        env: { PATH: process.env["PATH"] ?? "", HOME: dir, FAKE_CODEX_MODE: "warned" },
      }),
      model: "gpt-5.5",
      effort: null,
      workDirectory: work,
      log: (_event, fields) => counts.push(fields),
    });
    const result = await warned.generate(request);
    expect(JSON.parse(result.text)).toEqual({ count: request.user.length });
    expect(counts).toEqual([{ reasoning: 1, error: 1, agent_message: 1 }]);
    expect(JSON.stringify(counts)).not.toContain("fail closed");
  });

  it("never takes notices alone, nor an object without the schema's required fields, for an answer", async () => {
    const strict = { ...request, schema: { ...request.schema, required: ["count"] } };
    await expect(engine("only-errors").generate(strict)).rejects.toMatchObject({
      code: "invalid_output",
    });
    await expect(engine("missing-field").generate(strict)).rejects.toMatchObject({
      code: "invalid_output",
    });
  });

  it("tells each event by its type name alone, a notice's and a failure's by a fixed word", async () => {
    const seen: string[] = [];
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true });
    const watched = createCodexTextEngine({
      locate: async () => ({
        executable: launcher,
        env: { PATH: process.env["PATH"] ?? "", HOME: dir, FAKE_CODEX_MODE: "bad-request" },
      }),
      model: "gpt-5.5",
      effort: null,
      workDirectory: work,
      onEvent: (type, word) => seen.push(word === undefined ? type : `${type}:${word}`),
    });
    await expect(watched.generate(request)).rejects.toMatchObject({ reason: "http-400" });
    expect(seen).toEqual([
      "thread.started",
      "turn.started",
      "error:http-400",
      "turn.failed:http-400",
    ]);
    expect(seen.join(" ")).not.toContain("devis");
  });

  it("names a failed turn in a fixed word, an HTTP status as a number, never Codex's words", async () => {
    for (const [mode, reason] of [
      ["bad-request", "http-400"],
      ["stream", "stream"],
      ["connection", "connection"],
    ] as const) {
      const failure = await engine(mode)
        .generate(request)
        .catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: "rejected", reason });
      expect(
        JSON.stringify({ ...(failure as object), message: (failure as Error).message }),
      ).not.toContain("devis");
    }
  });

  it("tells an expired sign-in apart, in a fixed word, and an answer that is not the schema's", async () => {
    await expect(engine("signed-out").generate(request)).rejects.toMatchObject({
      code: "rejected",
      reason: "sign-in",
    });
    await expect(engine("no-answer").generate(request)).rejects.toMatchObject({
      code: "invalid_output",
    });
    await expect(engine("prose").generate(request)).rejects.toMatchObject({
      code: "invalid_output",
    });
  });

  it("writes the schema in the confinement's folder and gives back what it opened", async () => {
    const confined = mkdtempSync(join(dir, "confined-"));
    const record = join(dir, "record-confined.json");
    let released = 0;
    const confinedEngine = createCodexTextEngine({
      locate: async () => ({
        executable: launcher,
        env: { PATH: process.env["PATH"] ?? "", HOME: dir, FAKE_CODEX_RECORD: record },
      }),
      model: "gpt-5.5",
      effort: null,
      workDirectory: work,
      confine: ({ executable, args, env }) => ({
        executable,
        args,
        env,
        cwd: confined,
        release: () => (released += 1),
      }),
    });
    await confinedEngine.generate(request);
    const recorded = JSON.parse(readFileSync(record, "utf8")) as { cwd: string; schema: unknown };
    expect(realpathSync(recorded.cwd)).toBe(realpathSync(confined));
    expect(recorded.schema).toEqual(request.schema);
    expect(released).toBe(1);
  });

  it("ends the CLI when the request is cancelled", async () => {
    const stubborn = engine("stubborn");
    const controller = new AbortController();
    const pending = stubborn.generate(request, { signal: controller.signal });
    setTimeout(() => controller.abort(), 300);
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
    expect(stubborn.state()).toBe("ready");
    expect(stubborn.pid()).toBeUndefined();
  });
});
