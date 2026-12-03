import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  accountOf,
  CLAUDE_LOCKED_ARGUMENTS,
  claudeSessionArguments,
  createClaudeProvider,
  modelsOf,
  refreshClaudeSignIn,
  signInRefresher,
  versionAtLeast,
} from "./claude.ts";
import type { AssistantEvent, AssistantSessionOptions } from "./contract.ts";

// The Claude adapter against test/fake-claude.ts, started through a small
// shell launcher as the real `claude` would be.

const fake = resolve(import.meta.dirname, "../../test/fake-claude.ts");
let dir: string;
let launcher: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sondine-claude-test-"));
  launcher = join(dir, "claude");
  writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(launcher, 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const provider = (mode: string, extra: Record<string, string> = {}) =>
  createClaudeProvider({
    locate: async () => ({
      executable: launcher,
      env: { PATH: process.env["PATH"] ?? "", HOME: dir, FAKE_CLAUDE_MODE: mode, ...extra },
    }),
    detectTimeoutMs: 5_000,
  });

const session = (tools = true): AssistantSessionOptions => ({
  model: "opus",
  effort: "low",
  instructions: "You are Sondine's assistant.",
  workingDirectory: dir,
  tools: tools
    ? {
        server: {
          name: "sondine",
          command: "/A/sondine-mcp",
          args: [],
          env: { SONDINE_TOKEN: "sdc_secret" },
        },
        names: ["search_transcripts", "get_episode"],
      }
    : null,
});

/** Runs one message; the events until the turn or the session ends. */
async function turn(
  mode: string,
  text: string,
  options: { interruptAfterMs?: number; extra?: Record<string, string> } = {},
) {
  const events: AssistantEvent[] = [];
  const open = provider(mode, options.extra).open(session(), (event) => events.push(event));
  open.send(text);
  if (options.interruptAfterMs !== undefined) {
    setTimeout(() => open.interrupt(), options.interruptAfterMs);
  }
  for (let waited = 0; waited < 8_000; waited += 10) {
    if (
      events.some((e) => e.type === "turn-ended" || e.type === "turn-failed" || e.type === "failed")
    )
      break;
    await new Promise((wait) => setTimeout(wait, 10));
  }
  // A late `failed` after an interrupt.
  await new Promise((wait) => setTimeout(wait, 30));
  await open.close();
  return events;
}

// Each test starts real processes: a loaded Mac needs more than vitest's 5 s.
describe("Claude adapter", { timeout: 30_000 }, () => {
  it("runs the CLI with nothing of the user's: no tool, setting, hook, command or session on disk", () => {
    const args = claudeSessionArguments(session());
    for (const flag of [
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--no-session-persistence",
    ]) {
      expect(args).toContain(flag);
    }
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("");
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("dontAsk");
    expect(args[args.indexOf("--permission-prompts") + 1]).toBe("none");
    expect(args[args.indexOf("--allowedTools") + 1]).toBe(
      "mcp__sondine__search_transcripts,mcp__sondine__get_episode",
    );
    // The relay's key never reaches the command line.
    expect(args.join(" ")).not.toContain("sdc_secret");
    expect(JSON.parse(args[args.indexOf("--mcp-config") + 1]!)).toEqual({
      mcpServers: { sondine: { type: "stdio", command: "/A/sondine-mcp", args: [] } },
    });
    expect(CLAUDE_LOCKED_ARGUMENTS).toContain("--no-session-persistence");
    expect(CLAUDE_LOCKED_ARGUMENTS).toContain("--restricted");
  });

  it("says who is signed in and which models exist", async () => {
    const status = await provider("normal").detect();
    expect(status).toMatchObject({
      provider: "claude",
      state: "ready",
      version: "2.1.400",
      home: `${dir}/.claude`,
      account: { email: "teo@example.com", plan: "Claude Max", kind: "personal" },
    });
    // `default` is an alias of Opus: Opus is kept, as the default.
    expect(
      status.models.map((model) => [
        model.id,
        model.efforts,
        model.defaultEffort,
        model.isDefault,
        model.recommendation,
      ]),
    ).toEqual([
      ["opus", ["low", "medium", "high"], "high", true, null],
      ["haiku", [], null, false, "not-recommended"],
    ]);
    expect((await provider("signed-out").detect()).state).toBe("signed-out");
    expect((await provider("old").detect()).state).toBe("unsupported");
    const missing = createClaudeProvider({ locate: async () => ({ executable: null, env: {} }) });
    expect((await missing.detect()).state).toBe("missing");
  });

  it("speaks as « Codex (labo) » when a development build asks for the fake second provider (ADR 063)", async () => {
    const codex = createClaudeProvider({
      id: "codex",
      name: "Codex (labo)",
      lab: true,
      locate: async () => ({
        executable: launcher,
        env: { PATH: process.env["PATH"] ?? "", HOME: dir, FAKE_CLAUDE_FLAVOR: "codex" },
      }),
      detectTimeoutMs: 5_000,
    });
    expect({ id: codex.id, name: codex.name, lab: codex.lab }).toEqual({
      id: "codex",
      name: "Codex (labo)",
      lab: true,
    });
    const status = await codex.detect();
    expect(status).toMatchObject({
      provider: "codex",
      name: "Codex (labo)",
      state: "ready",
      account: { email: "labo@exemple.fr", plan: "ChatGPT (labo)" },
    });
    expect(status.models.map((model) => model.id)).toEqual(["gpt-5.5", "gpt-5.5-mini"]);
  });

  it("runs detection confined, and the sessions only when asked (ADR 063)", async () => {
    const confined: string[] = [];
    const confine = (command: {
      executable: string;
      args: readonly string[];
      env: Readonly<Record<string, string>>;
    }) => {
      confined.push(command.args.includes("--include-partial-messages") ? "session" : "detect");
      return { executable: command.executable, args: command.args, env: command.env };
    };
    const make = (sessions: boolean) =>
      createClaudeProvider({
        locate: async () => ({
          executable: launcher,
          env: { PATH: process.env["PATH"] ?? "", HOME: dir, FAKE_CLAUDE_MODE: "normal" },
        }),
        detectTimeoutMs: 5_000,
        confine,
        confineSessions: sessions,
        detectDirectory: dir,
      });
    await make(false).detect();
    const unconfinedSession = make(false).open(session(false), () => {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    await unconfinedSession.close();
    expect(confined).toEqual(["detect"]);
    const confinedSession = make(true).open(session(false), () => {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    await confinedSession.close();
    expect(confined).toEqual(["detect", "session"]);
  });

  it("tells the kind of account, which decides what the consent says (ADR 063)", () => {
    const kind = (account: Record<string, unknown>) => accountOf({ account })?.kind ?? null;
    expect(
      kind({ email: "a@b.c", subscriptionType: "Claude Max", apiProvider: "firstParty" }),
    ).toBe("personal");
    expect(kind({ email: "a@b.c", subscriptionType: "Claude Team" })).toBe("business");
    expect(kind({ email: "a@b.c", subscriptionType: "enterprise" })).toBe("business");
    expect(kind({ apiKeySource: "ANTHROPIC_API_KEY" })).toBe("api-key");
    expect(kind({ subscriptionType: "Claude Max", apiProvider: "bedrock" })).toBe("cloud");
    expect(kind({})).toBeNull();
    expect(accountOf({})).toBeNull();
  });

  it("recommends Sonnet and advises against Haiku, by family (ADR 028)", () => {
    const models = modelsOf({
      models: ["sonnet", "claude-sonnet-5-5[1m]", "haiku", "opus", "claude-fable-5-2"].map(
        (value) => ({ value, displayName: value }),
      ),
    });
    expect(models.map((model) => [model.id, model.recommendation])).toEqual([
      ["sonnet", "recommended"],
      ["claude-sonnet-5-5[1m]", "recommended"],
      ["haiku", "not-recommended"],
      ["opus", null],
      ["claude-fable-5-2", null],
    ]);
  });

  it("streams an answer with its tool call, and hands the key to the CLI's environment only", async () => {
    const record = join(dir, "record.json");
    const events = await turn("normal", "Quand doit-on se rappeler ?", {
      extra: { FAKE_CLAUDE_RECORD: record },
    });
    expect(events.filter((e) => e.type !== "text")).toEqual([
      {
        type: "tool-started",
        callId: "toolu_1",
        tool: "search_transcripts",
        input: { text: "Quand doit-on se rap" },
      },
      { type: "tool-ended", callId: "toolu_1", ok: true },
      { type: "turn-ended", reason: "complete" },
    ]);
    const text = events.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join("");
    expect(text).toBe("Vous devez rappeler jeudi.");
    const seen = JSON.parse(readFileSync(record, "utf8")) as {
      token: string;
      args: string[];
      cwd: string;
    };
    expect(seen.token).toBe("sdc_secret");
    expect(seen.args.join(" ")).not.toContain("sdc_secret");
  });

  it("stops a session that offers another tool or an unknown kind of content", async () => {
    for (const mode of ["rogue", "odd-block"]) {
      const events = await turn(mode, "hello");
      expect(events.at(-1), mode).toMatchObject({
        type: "failed",
        failure: { code: "refused-tool" },
      });
    }
  });

  it("stops a turn on interrupt, and ends a CLI that does not stop", async () => {
    const stopped = await turn("normal", "hello", { interruptAfterMs: 1 });
    expect(stopped.find((e) => e.type === "turn-ended")).toEqual({
      type: "turn-ended",
      reason: "interrupted",
    });
    const stubborn = await turn("stubborn", "hello", { interruptAfterMs: 50 });
    expect(
      stubborn.filter((e) => e.type === "turn-ended" || e.type === "failed").map((e) => e.type),
    ).toEqual(["turn-ended", "failed"]);
  });

  it("says when the CLI is signed out", async () => {
    const events = await turn("signed-out", "hello");
    expect(events.at(-1)).toMatchObject({ type: "turn-failed", failure: { code: "signed-out" } });
  });

  it("compares versions", () => {
    expect(versionAtLeast("2.1.319", "2.1.319")).toBe(true);
    expect(versionAtLeast("2.10.0", "2.1.319")).toBe(true);
    expect(versionAtLeast("2.1.300", "2.1.319")).toBe(false);
    expect(versionAtLeast("unknown", "2.1.319")).toBe(false);
  });
});

describe("the sign-in's refresh before a confined start (ADR 063)", () => {
  it("asks only initialize, with the locked options and no text, and waits for the CLI to exit by itself", async () => {
    const record = join(dir, "record-refresh.json");
    const how = await refreshClaudeSignIn({
      executable: launcher,
      env: {
        PATH: process.env["PATH"] ?? "",
        HOME: dir,
        FAKE_CLAUDE_MODE: "normal",
        FAKE_CLAUDE_RECORD: record,
      },
      workDirectory: dir,
    });
    expect(how).toBe("exited");
    expect(JSON.parse(readFileSync(record, "utf8")).args).toEqual([...CLAUDE_LOCKED_ARGUMENTS]);
  });

  it("never stops a CLI that is still at it: Sondine goes on, and it ends on its own", async () => {
    const slow = join(dir, "slow-claude");
    const ended = join(dir, "slow-ended");
    writeFileSync(slow, `#!/bin/sh\nsleep 1\ntouch "${ended}"\n`);
    chmodSync(slow, 0o755);
    const how = await refreshClaudeSignIn(
      { executable: slow, env: { PATH: "/usr/bin:/bin" }, workDirectory: dir },
      100,
    );
    expect(how).toBe("waiting");
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(existsSync(ended)).toBe(true);
  });

  const command = { executable: "/A/claude", env: {}, workDirectory: "/tmp/w" };

  it("runs once for starts close together, and again after a minute", async () => {
    let now = 0;
    let runs = 0;
    let finish = () => undefined as void;
    const refresh = signInRefresher({
      refresh: () =>
        new Promise((resolve) => {
          runs += 1;
          finish = () => resolve("exited");
        }),
      now: () => now,
    });
    const first = refresh(command);
    const second = refresh(command);
    expect(runs).toBe(1);
    finish();
    await Promise.all([first, second]);
    now = 30_000;
    await refresh(command);
    expect(runs).toBe(1);
    now = 61_000;
    const third = refresh(command);
    expect(runs).toBe(2);
    finish();
    await third;
  });

  it("lets the start go on when the refresh failed or is slow: a confined CLI never spends the token", async () => {
    const problems: string[] = [];
    const failing = signInRefresher({
      refresh: () => Promise.reject(new Error("no")),
      problem: (what) => problems.push(what),
    });
    await expect(failing(command)).resolves.toBeUndefined();
    const slow = signInRefresher({
      refresh: () => Promise.resolve("waiting"),
      problem: (what) => problems.push(what),
    });
    await expect(slow(command)).resolves.toBeUndefined();
    expect(problems).toEqual(["refresh-failed", "refresh-slow"]);
  });
});
