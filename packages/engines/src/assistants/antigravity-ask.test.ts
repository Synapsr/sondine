import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_ASK_AGENT,
  ANTIGRAVITY_ASK_SETTINGS,
  ANTIGRAVITY_ASK_TOOLS,
  antigravityAskAgent,
  antigravityAskArguments,
  openAntigravitySession,
  sondineToolSchemas,
} from "./antigravity-ask.ts";
import type { AssistantEvent } from "./contract.ts";

// « Demander »'s Antigravity session against test/fake-agy.ts (its `ask-…`
// modes), started through a small shell launcher as the real `agy` would be.

const fake = resolve(import.meta.dirname, "../../test/fake-agy.ts");
const KEY = "SYNTHETIC-SESSION-KEY";
let dir: string;
let launcher: string;
let sondine: Server;
let mcpUrl = "";
const mcpAsked: { auth: string | undefined; method: string }[] = [];
/**
 * How long a wait on the fake CLI may take: each start is a shell, then
 * Node reading a TypeScript file, which a loaded Mac (CI's runner) takes
 * more than `expect.poll`'s 1 s default to do. The waits are on conditions
 * the session always reaches; only how soon depends on the machine.
 */
const CLI = { timeout: 10_000 } as const;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "sondine-agy-ask-test-"));
  launcher = join(dir, "agy");
  writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(launcher, 0o755);
  // Sondine's MCP server: its key checked, two tools listed.
  sondine = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    request.on("end", () => {
      const message = (body === "" ? {} : JSON.parse(body)) as { id?: number; method?: string };
      mcpAsked.push({
        auth: request.headers.authorization,
        method: message.method ?? request.method ?? "",
      });
      if (request.headers.authorization !== `Bearer ${KEY}`) return response.writeHead(401).end();
      if (message.id === undefined) return response.writeHead(202).end();
      const result =
        message.method === "tools/list"
          ? {
              tools: [
                {
                  name: "search_transcripts",
                  description: "Searches the transcripts.",
                  inputSchema: { type: "object", properties: { text: { type: "string" } } },
                },
                {
                  name: "get_status",
                  description: "Says the status.",
                  inputSchema: { type: "object" },
                },
              ],
            }
          : {};
      response.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    });
  });
  await new Promise<void>((done) => sondine.listen(0, "127.0.0.1", done));
  mcpUrl = `http://127.0.0.1:${(sondine.address() as AddressInfo).port}/mcp`;
});
afterAll(async () => {
  await new Promise((done) => sondine.close(done));
  rmSync(dir, { recursive: true, force: true });
});

/** A session on the fake in `mode`, its events gathered, each start recorded. */
function open(
  mode: string,
  options: {
    confined?: boolean;
    env?: Record<string, string>;
    schemas?: Parameters<typeof openAntigravitySession>[0]["schemas"];
    /** Called as the confinement is given back. */
    onRelease?: () => void;
  } = {},
) {
  const work = mkdtempSync(join(dir, "work-"));
  const record = join(work, "record.jsonl");
  const events: AssistantEvent[] = [];
  const env = {
    PATH: process.env["PATH"] ?? "",
    HOME: dir,
    FAKE_AGY_MODE: mode,
    FAKE_AGY_RECORD: record,
    ...options.env,
  };
  let released = 0;
  const session = openAntigravitySession(
    {
      locate: async () => ({ executable: launcher, env }),
      interruptGraceMs: 2_000,
      ...(options.schemas === undefined ? {} : { schemas: options.schemas }),
      ...(options.confined === true
        ? {
            // As the app's confinement does: a home and a gate of its own (here a stand-in).
            confine:
              () =>
              async ({ executable, args }) => {
                const home = join(work, "home");
                mkdirSync(home, { recursive: true });
                return {
                  executable,
                  args,
                  env: { ...env, HOME: home, CLOUD_CODE_URL: "http://127.0.0.1:4/PREFIX" },
                  cwd: work,
                  release: () => {
                    released += 1;
                    options.onRelease?.();
                  },
                };
              },
          }
        : {}),
    },
    {
      model: "gemini-4-neon-high",
      effort: null,
      instructions: "Answer from Sondine.",
      tools: {
        server: { kind: "http", name: "sondine", url: mcpUrl, key: KEY },
        names: ["search_transcripts"],
      },
      workingDirectory: work,
    },
    (event) => events.push(event),
  );
  const ended = (from: number) =>
    events
      .slice(from)
      .find((event) => ["turn-ended", "turn-failed", "failed"].includes(event.type));
  const turn = async (text: string) => {
    const from = events.length;
    session.send(text);
    await expect.poll(() => ended(from), CLI).toBeDefined();
    return events.slice(from);
  };
  const starts = () =>
    existsSync(record)
      ? readFileSync(record, "utf8")
          .trim()
          .split("\n")
          .map(
            (line) =>
              JSON.parse(line) as {
                pid?: number;
                startedAt?: number;
                exited?: number;
                at?: number;
                args: string[];
                agent: string | null;
                mcp: string | null;
                message?: string;
              },
          )
          .filter((line) => line.message === undefined && line.exited === undefined)
      : [];
  /** The messages the CLI read, in order. */
  const messages = () =>
    existsSync(record)
      ? readFileSync(record, "utf8")
          .trim()
          .split("\n")
          .map((line) => (JSON.parse(line) as { message?: string }).message)
          .filter((message): message is string => message !== undefined)
      : [];
  /** When each CLI exited, by its pid. */
  const exits = () =>
    existsSync(record)
      ? new Map(
          readFileSync(record, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as { exited?: number; at?: number })
            .filter((line) => line.exited !== undefined)
            .map((line) => [line.exited!, line.at!] as const),
        )
      : new Map<number, number>();
  return { session, events, turn, starts, messages, exits, released: () => released };
}

// Each test starts real processes, some two: a loaded Mac needs more than vitest's 5 s.
describe("« Demander » with Antigravity", { timeout: 30_000 }, () => {
  it("starts the run's agent, the model, Sondine's server allowed and the rest denied, never a prompt as an argument", () => {
    const args = antigravityAskArguments("gemini-4-neon-high", null);
    const value = (flag: string) => args[args.indexOf(flag) + 1];
    expect(value("--agent")).toBe(ANTIGRAVITY_ASK_AGENT);
    expect(value("--model")).toBe("gemini-4-neon-high");
    expect(value("--input-format")).toBe("stream-json");
    expect(args).toContain("--disable-slash-commands");
    expect(JSON.parse(value("--settings") ?? "")).toEqual(ANTIGRAVITY_ASK_SETTINGS);
    expect(ANTIGRAVITY_ASK_SETTINGS.permissions.allow).toEqual(["mcp(sondine/*)"]);
    expect(ANTIGRAVITY_ASK_SETTINGS.permissions.deny).toEqual(
      expect.arrayContaining(["command(*)", "read_url(*)", "execute_url(*)", "write_file(*)"]),
    );
    expect(args).not.toContain("--conversation");
    expect(antigravityAskArguments("m", "c0ffee").slice(-2)).toEqual(["--conversation", "c0ffee"]);
    expect([...ANTIGRAVITY_ASK_TOOLS].sort()).toEqual([
      "call_mcp_tool",
      "list_resources",
      "manage_task",
      "read_resource",
    ]);
  });

  it("gives the agent no tool of its own, Sondine's instructions, and each tool's schema", () => {
    const agent = antigravityAskAgent("Answer from Sondine.", [
      { name: "search_transcripts", description: "Searches.", inputSchema: { type: "object" } },
    ]);
    expect(agent).toContain("tools: []\n");
    expect(agent).toContain("excludeDefaultComponents: true\n");
    expect(agent).toContain("subagent: false\n");
    expect(agent).toContain("Answer from Sondine.");
    expect(agent).toContain('ServerName "sondine"');
    expect(agent).toContain(
      '### search_transcripts\nSearches.\nArguments (JSON schema): {"type":"object"}',
    );
  });

  it("asks Sondine's server the session's tools' schemas, with its key, those alone", async () => {
    mcpAsked.length = 0;
    const tools = await sondineToolSchemas(
      { kind: "http", name: "sondine", url: mcpUrl, key: KEY },
      ["search_transcripts"],
    );
    expect(tools.map((tool) => tool.name)).toEqual(["search_transcripts"]);
    expect(mcpAsked.map((one) => one.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
      "DELETE",
    ]);
    expect(mcpAsked.every((one) => one.auth === `Bearer ${KEY}`)).toBe(true);
  });

  it("answers a message with Sondine's call and the answer's words", async () => {
    const { session, turn, starts } = open("ask-normal");
    try {
      const events = await turn("Qu'a dit Alice ?");
      expect(events).toEqual([
        {
          type: "tool-started",
          callId: "c0ffee-1",
          tool: "search_transcripts",
          input: { text: "vélo" },
        },
        { type: "tool-ended", callId: "c0ffee-1", ok: true },
        { type: "text", delta: "Alice " },
        { type: "text", delta: "va acheter un vélo." },
        { type: "turn-ended", reason: "complete" },
      ]);
      // A second message, the same CLI: one start for the discussion.
      await turn("Et Bruno ?");
      expect(starts()).toHaveLength(1);
      const [start] = starts();
      expect(start?.args.join(" ")).not.toContain("Alice");
      expect(start?.agent).toContain('"properties":{"text":{"type":"string"}}');
      expect(start?.agent).not.toContain("get_status");
    } finally {
      await session.close();
    }
  });

  it("tells the CLI Sondine's server by the gate's address when confined: no key in its configuration", async () => {
    const { session, turn, starts, released } = open("ask-normal", { confined: true });
    await turn("Qu'a dit Alice ?");
    const config = JSON.parse(starts()[0]?.mcp ?? "{}") as Record<string, unknown>;
    expect(config).toEqual({ mcpServers: { sondine: { url: "http://127.0.0.1:4/PREFIX/mcp" } } });
    expect(starts()[0]?.mcp).not.toContain(KEY);
    await session.close();
    expect(released()).toBe(1);
  });

  it.each([
    ["another server's tool", "ask-other-server"],
    ["a tool not the session's", "ask-other-tool"],
    ["a tool of its own", "ask-builtin"],
    ["a sub-agent", "ask-subagent"],
    ["Antigravity's own MCP tool, on Sondine's server", "ask-read-resource"],
    ["another agent than the run's", "ask-other-agent"],
  ])("stops the discussion at %s", async (_what, mode) => {
    const { session, turn } = open(mode);
    try {
      const events = await turn("Qu'a dit Alice ?");
      expect(events.at(-1)).toEqual({
        type: "failed",
        failure: { code: "refused-tool", message: "Antigravity went beyond Sondine's tools." },
      });
      expect(events.some((event) => event.type === "tool-started")).toBe(false);
      expect(() => session.send("Encore ?")).toThrow();
    } finally {
      await session.close();
    }
  });

  it("names a failed turn by a fixed reason, never the CLI's words, and takes the next message", async () => {
    const { session, turn } = open("ask-error");
    try {
      const events = await turn("Qu'a dit Alice ?");
      expect(events.at(-1)).toEqual({
        type: "turn-failed",
        failure: { code: "usage-limit", message: "Antigravity's limit is reached." },
      });
      expect(JSON.stringify(events)).not.toContain("Alice");
      expect(session.running()).toBe(false);
    } finally {
      await session.close();
    }
  });

  it("names a failure it cannot read « unavailable », never in the CLI's words", async () => {
    const { session, turn } = open("ask-failed");
    try {
      const events = await turn("Qu'a dit Alice ?");
      expect(events.at(-1)).toEqual({
        type: "turn-failed",
        failure: { code: "unavailable", message: "Antigravity did not answer." },
      });
    } finally {
      await session.close();
    }
  });

  it("stops a turn when asked, then starts the CLI again on the same conversation", async () => {
    const { session, events, starts } = open("ask-stall");
    try {
      session.send("Premier message.");
      await expect.poll(() => starts().length, CLI).toBe(1);
      session.interrupt();
      await expect
        .poll(() => events.at(-1), CLI)
        .toEqual({ type: "turn-ended", reason: "interrupted" });
      session.send("Second message.");
      await expect.poll(() => starts().length, CLI).toBe(2);
      expect(starts()[1]?.args.slice(-2)).toEqual(["--conversation", "c0ffee"]);
    } finally {
      await session.close();
    }
  });

  it("sends nothing of a message stopped before the CLI was ready: the next one goes alone", async () => {
    let ready: () => void = () => undefined;
    const waiting = new Promise<void>((done) => (ready = done));
    const { session, events, messages } = open("ask-normal", {
      // Sondine's schemas come late: the CLI is not ready yet.
      schemas: async () => {
        await waiting;
        return [{ name: "search_transcripts", description: "", inputSchema: { type: "object" } }];
      },
    });
    try {
      session.send("Premier message, arrêté.");
      session.interrupt();
      expect(events.at(-1)).toEqual({ type: "turn-ended", reason: "interrupted" });
      session.send("Second message.");
      ready();
      await expect
        .poll(() => events.at(-1), CLI)
        .toEqual({ type: "turn-ended", reason: "complete" });
      expect(messages()).toEqual(["Second message."]);
    } finally {
      await session.close();
    }
  });

  it.each([
    ["a discussion stopped by its tripwire", "ask-builtin"],
    ["a discussion closed", "ask-normal"],
  ])("gives its confinement back only once the CLI exited: %s", async (_what, mode) => {
    const alive: boolean[] = [];
    let pid = 0;
    const isAlive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const { session, turn, starts, released } = open(mode, {
      confined: true,
      env: { FAKE_AGY_SLOW_EXIT: "400" },
      onRelease: () => alive.push(isAlive()),
    });
    await turn("Qu'a dit Alice ?");
    pid = starts()[0]?.pid ?? 0;
    expect(pid).toBeGreaterThan(0);
    await session.close();
    await expect.poll(() => released(), CLI).toBe(1);
    expect(alive).toEqual([false]);
  });

  it("starts the CLI again only once the interrupted one exited", async () => {
    const { session, events, starts, exits } = open("ask-stall", {
      // Slow to exit once told to: a start that did not wait would come first.
      env: { FAKE_AGY_SLOW_EXIT: "400" },
    });
    try {
      session.send("Premier message.");
      await expect.poll(() => starts().length, CLI).toBe(1);
      session.interrupt();
      await expect
        .poll(() => events.at(-1), CLI)
        .toEqual({ type: "turn-ended", reason: "interrupted" });
      session.send("Second message.");
      await expect.poll(() => starts().length, CLI).toBe(2);
      const [first, second] = starts();
      const exited = exits().get(first?.pid ?? 0);
      expect(exited).toBeDefined();
      expect(second?.startedAt ?? 0).toBeGreaterThanOrEqual(exited ?? Infinity);
    } finally {
      await session.close();
    }
  });

  it("ends the discussion, as a failure, when the CLI cannot start", async () => {
    const events: AssistantEvent[] = [];
    const work = mkdtempSync(join(dir, "work-"));
    const session = openAntigravitySession(
      {
        locate: async () => ({ executable: join(dir, "no-such-agy"), env: { PATH: "/usr/bin" } }),
        schemas: async () => [],
      },
      {
        model: "gemini-4-neon-high",
        effort: null,
        instructions: "Answer.",
        tools: { server: { kind: "http", name: "sondine", url: mcpUrl, key: KEY }, names: [] },
        workingDirectory: work,
      },
      (event) => events.push(event),
    );
    session.send("Bonjour.");
    await expect
      .poll(() => events.at(-1), CLI)
      .toEqual({
        type: "failed",
        failure: { code: "crashed", message: "Antigravity did not start." },
      });
    await session.close();
  });
});
