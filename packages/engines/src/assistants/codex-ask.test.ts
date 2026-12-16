import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { CODEX_DISABLED_FEATURES } from "./codex.ts";
import { CODEX_ASK_ARGUMENTS, openCodexSession } from "./codex-ask.ts";
import type { AssistantEvent, AssistantSession } from "./contract.ts";

// « Demander » with Codex (ADR 063), against the fake `codex app-server`
// (test/fake-codex.ts): Sondine's server alone, its key on stdin, and the
// tripwire that stops a session at anything but an answer, its reasoning
// and Sondine's tools.

const fake = resolve(import.meta.dirname, "../../test/fake-codex.ts");
const KEY = "sdc_SYNTHETIC_KEY";

let dir: string;
let launcher: string;
const sessions: AssistantSession[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sondine-codex-ask-test-"));
  launcher = join(dir, "codex");
  writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(launcher, 0o755);
});
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function open(mode: string) {
  const record = join(dir, `record-${Math.random().toString(36).slice(2)}.jsonl`);
  const events: AssistantEvent[] = [];
  const session = openCodexSession(
    {
      locate: async () => ({
        executable: launcher,
        env: { PATH: process.env["PATH"] ?? "", FAKE_CODEX_MODE: mode, FAKE_CODEX_RECORD: record },
      }),
      interruptGraceMs: 300,
    },
    {
      model: "gpt-test",
      effort: "low",
      instructions: "Answer from Sondine.",
      tools: {
        server: { kind: "http", name: "sondine", url: "http://127.0.0.1:9/mcp", key: KEY },
        names: ["search", "get_episode"],
      },
      workingDirectory: dir,
    },
    (event) => events.push(event),
  );
  sessions.push(session);
  const asked = () =>
    (existsSync(record) ? readFileSync(record, "utf8") : "")
      .trim()
      .split("\n")
      .filter((line) => line !== "")
      .map(
        (line) =>
          JSON.parse(line) as {
            method: string;
            params: Record<string, unknown>;
            remoteControlOff: boolean;
          },
      );
  return { session, events, asked };
}

const until = async (check: () => boolean, ms = 10_000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};
const ended = (events: AssistantEvent[]) =>
  events.some((event) => ["turn-ended", "turn-failed", "failed"].includes(event.type));

// Each test starts real processes: a loaded Mac needs more than vitest's 5 s,
// which would cut `until`'s own deadline short.
describe("« Demander » with Codex", { timeout: 30_000 }, () => {
  it("starts its app server locked, with Sondine's server alone and its key on stdin", async () => {
    const { session, events, asked } = open("normal");
    session.send("Dis ok");
    await until(() => ended(events));
    expect(events).toEqual([
      { type: "text", delta: "Bon" },
      { type: "text", delta: "jour" },
      { type: "turn-ended", reason: "complete" },
    ]);
    const calls = asked();
    expect(calls.map((call) => call.method)).toEqual([
      "initialize",
      "initialized",
      "thread/start",
      "turn/start",
    ]);
    expect(calls.every((call) => call.remoteControlOff)).toBe(true);
    const thread = calls[2]?.params;
    expect(thread).toMatchObject({
      model: "gpt-test",
      approvalPolicy: "never",
      sandbox: "read-only",
      ephemeral: true,
      baseInstructions: "Answer from Sondine.",
      config: {
        model_reasoning_effort: "low",
        "mcp_servers.sondine": {
          url: "http://127.0.0.1:9/mcp",
          http_headers: { Authorization: `Bearer ${KEY}` },
          enabled_tools: ["search", "get_episode"],
          default_tools_approval_mode: "approve",
        },
      },
    });
    // One server: no other key of the configuration names one.
    const servers = Object.keys((thread?.["config"] ?? {}) as object).filter((key) =>
      key.startsWith("mcp_servers"),
    );
    expect(servers).toEqual(["mcp_servers.sondine"]);
    expect(calls[3]?.params).toMatchObject({
      threadId: "thread-1",
      input: [{ type: "text", text: "Dis ok" }],
    });
  });

  it("runs every tool feature off but code mode, no sub-agent, no approval, no web search, no question, no AGENTS.md", () => {
    const flags = CODEX_ASK_ARGUMENTS.join(" ");
    for (const feature of CODEX_DISABLED_FEATURES.filter((name) => name !== "code_mode_host")) {
      expect(flags).toContain(`--disable ${feature}`);
    }
    // Code mode's host on: the one way Sondine's tools reach a `code_mode_only` model.
    expect(flags).not.toContain("--disable code_mode_host");
    for (const lock of [
      'approval_policy="never"',
      'sandbox_mode="read-only"',
      'web_search="disabled"',
      "tools.experimental_request_user_input.enabled=false",
      "project_doc_max_bytes=0",
      "mcp_servers={}",
      "agents.enabled=false",
      "features.multi_agent_v2.disable_native_tools=true",
    ]) {
      expect(CODEX_ASK_ARGUMENTS).toContain(lock);
    }
    // The key never in an argument.
    expect(flags).not.toContain("sdc_");
  });

  it("tells Sondine's tools as they are called", async () => {
    const { session, events } = open("tool");
    session.send("Le devis ?");
    await until(() => ended(events));
    expect(events.slice(0, 2)).toEqual([
      { type: "tool-started", callId: "call-1", tool: "search", input: { query: "devis" } },
      { type: "tool-ended", callId: "call-1", ok: true },
    ]);
    expect(events.at(-1)).toEqual({ type: "turn-ended", reason: "complete" });
  });

  it.each([
    "other-server",
    "other-tool",
    "file-change",
    "command",
    "unknown-item",
    "approval",
    "plan",
  ])("stops the session at anything but an answer and Sondine's tools: %s", async (mode) => {
    const { session, events } = open(mode);
    session.send("Dis ok");
    await until(() => ended(events));
    expect(events.filter((event) => event.type !== "text")).toEqual([
      {
        type: "failed",
        failure: {
          code: "refused-tool",
          message: "Codex tried something other than Sondine's tools, so Sondine stopped it.",
        },
      },
    ]);
    expect(() => session.send("encore")).toThrow();
  });

  it.each([
    ["signed-out", "signed-out"],
    ["limit", "usage-limit"],
  ])("fails a turn %s in words of its own, and takes another message", async (mode, code) => {
    const { session, events } = open(mode);
    session.send("Dis ok");
    await until(() => ended(events));
    expect(events.at(-1)).toMatchObject({ type: "turn-failed", failure: { code } });
    expect(session.running()).toBe(false);
  });

  it("stops a turn on interrupt, and ends a Codex that does not stop", async () => {
    const stubborn = open("stubborn");
    stubborn.session.send("Dis ok");
    await until(() => stubborn.asked().some((call) => call.method === "turn/start"));
    stubborn.session.interrupt();
    await until(() => ended(stubborn.events));
    expect(stubborn.events).toEqual([{ type: "turn-ended", reason: "interrupted" }]);
    expect(stubborn.asked().map((call) => call.method)).toContain("turn/interrupt");

    const deaf = open("deaf");
    deaf.session.send("Dis ok");
    await until(() => deaf.asked().some((call) => call.method === "turn/start"));
    deaf.session.interrupt();
    await until(() => deaf.events.some((event) => event.type === "failed"));
    expect(deaf.events.map((event) => event.type)).toEqual(["turn-ended", "failed"]);
  });
});
