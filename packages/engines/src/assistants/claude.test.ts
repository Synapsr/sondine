import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  accountOf,
  CLAUDE_LOCKED_ARGUMENTS,
  claudeMcpConfig,
  claudeSessionArguments,
  createClaudeProvider,
  modelsOf,
  accessTokenOf,
  claudeKeychainItem,
  readClaudeAccessToken,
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
          kind: "stdio",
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

  it("runs detection and sessions confined (ADR 063)", async () => {
    const confined: string[] = [];
    const confine = (command: {
      executable: string;
      args: readonly string[];
      env: Readonly<Record<string, string>>;
    }) => {
      confined.push(command.args.includes("--include-partial-messages") ? "session" : "detect");
      return { executable: command.executable, args: command.args, env: command.env };
    };
    const provider = createClaudeProvider({
      locate: async () => ({
        executable: launcher,
        env: { PATH: process.env["PATH"] ?? "", HOME: dir, FAKE_CLAUDE_MODE: "normal" },
      }),
      detectTimeoutMs: 5_000,
      confine,
      detectDirectory: dir,
    });
    await provider.detect();
    const opened = provider.open(session(false), () => {});
    // The session's confinement comes once its start reached it, however long that takes.
    await expect.poll(() => confined.length, { timeout: 10_000 }).toBe(2);
    await opened.close();
    expect(confined).toEqual(["detect", "session"]);
  });

  it("puts the endpoint's key in the configuration read from descriptor 4, never on the command line (ADR 063)", () => {
    const tools = {
      server: {
        kind: "http" as const,
        name: "sondine",
        url: "http://127.0.0.1:4321/mcp",
        key: "sdc_secret",
      },
      names: ["get_status"],
    };
    expect(JSON.parse(claudeMcpConfig(tools))).toEqual({
      mcpServers: {
        sondine: {
          type: "http",
          url: "http://127.0.0.1:4321/mcp",
          headers: { Authorization: "Bearer sdc_secret" },
        },
      },
    });
    const args = claudeSessionArguments({ ...session(false), tools });
    expect(args[args.indexOf("--mcp-config") + 1]).toBe("/dev/fd/4");
    expect(args.join(" ")).not.toContain("sdc_secret");
  });

  it("gives a session the endpoint's key on descriptor 4, not in its environment (ADR 063)", async () => {
    const record = join(dir, "record-endpoint.json");
    const provider = createClaudeProvider({
      locate: async () => ({
        executable: launcher,
        env: {
          PATH: process.env["PATH"] ?? "",
          HOME: dir,
          FAKE_CLAUDE_MODE: "normal",
          FAKE_CLAUDE_RECORD: record,
        },
      }),
      detectTimeoutMs: 5_000,
    });
    await new Promise<void>((resolve) => {
      const opened = provider.open(
        {
          ...session(false),
          tools: {
            server: {
              kind: "http",
              name: "sondine",
              url: "http://127.0.0.1:4321/mcp",
              key: "sdc_secret",
            },
            names: ["get_status"],
          },
        },
        (event) => {
          if (event.type === "turn-ended" || event.type === "failed")
            void opened.close().then(resolve);
        },
      );
      opened.send("bonjour");
    });
    const recorded = JSON.parse(readFileSync(record, "utf8")) as {
      args: string[];
      envHasKey: boolean;
      mcpConfig: string | null;
    };
    expect(recorded.args.join(" ")).not.toContain("sdc_secret");
    expect(recorded.envHasKey).toBe(false);
    expect(recorded.mcpConfig).toContain("Bearer sdc_secret");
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

describe("what a confined session holds, until its process exits (ADR 063)", () => {
  it("gives back what its confinement opened only once its CLI exited, even one that ignores SIGTERM", async () => {
    let released = 0;
    let exitedAt = 0;
    const provider = createClaudeProvider({
      locate: async () => ({
        executable: launcher,
        env: { PATH: process.env["PATH"] ?? "", HOME: dir, FAKE_CLAUDE_MODE: "sigterm-deaf" },
      }),
      detectTimeoutMs: 5_000,
      confine: ({ executable, args, env }) => ({
        executable,
        args,
        env,
        release: () => {
          released += 1;
          exitedAt = Date.now();
        },
      }),
    });
    // Its answer comes from code run after its SIGTERM handler is in place:
    // a fixed wait could signal it, on a loaded machine, before (CI, #105).
    let answered = () => undefined as void;
    const ready = new Promise<void>((done) => {
      answered = done;
    });
    const opened = provider.open(session(false), (event) => {
      if (event.type === "turn-ended") answered();
    });
    opened.send("bonjour");
    await ready;
    const closing = Date.now();
    await opened.close();
    await new Promise((done) => setTimeout(done, 200));
    // Not when it was asked to stop: when it was gone (SIGKILL, after the grace).
    expect(released).toBe(1);
    expect(exitedAt - closing).toBeGreaterThanOrEqual(1_500);
  }, 15_000);
});

describe("the sign-in's refresh before a confined start (ADR 063)", () => {
  it("asks only initialize, with the locked options and no text, in a new empty folder, and waits for the CLI to exit", async () => {
    const record = join(dir, "record-refresh.json");
    await refreshClaudeSignIn({
      executable: launcher,
      env: {
        PATH: process.env["PATH"] ?? "",
        HOME: dir,
        FAKE_CLAUDE_MODE: "normal",
        FAKE_CLAUDE_RECORD: record,
      },
    });
    const recorded = JSON.parse(readFileSync(record, "utf8")) as { args: string[]; cwd: string };
    expect(recorded.args).toEqual([...CLAUDE_LOCKED_ARGUMENTS]);
    // Never the journal's folder, where a confined run may have left files; gone after.
    expect(recorded.cwd).toContain("sondine-claude-refresh-");
    expect(recorded.cwd).not.toContain(realpathSync(dir));
    expect(existsSync(recorded.cwd)).toBe(false);
  });

  it("never stops a CLI that is still at it: it resolves when the CLI ends on its own", async () => {
    const slow = join(dir, "slow-claude");
    const ended = join(dir, "slow-ended");
    writeFileSync(slow, `#!/bin/sh\nsleep 1\ntouch "${ended}"\n`);
    chmodSync(slow, 0o755);
    await refreshClaudeSignIn({ executable: slow, env: { PATH: "/usr/bin:/bin" } });
    expect(existsSync(ended)).toBe(true);
  });

  const command = { executable: "/A/claude", env: {} };

  it("keeps one refresh running until it exits, however long the starts waited", async () => {
    let now = 0;
    let runs = 0;
    let finish = () => undefined as void;
    const problems: string[] = [];
    const account = { email: "vous@exemple.fr", subscriptionType: "max" };
    const refresh = signInRefresher({
      refresh: () =>
        new Promise((resolve) => {
          runs += 1;
          finish = () => resolve(account);
        }),
      now: () => now,
      waitMs: 30,
      problem: (what) => problems.push(what),
    });
    // Three starts, each past its wait: each goes on, none starts another refresh.
    expect(await refresh(command)).toBeNull();
    now = 120_000;
    await refresh(command);
    now = 240_000;
    await refresh(command);
    expect(runs).toBe(1);
    expect(problems).toEqual(["refresh-slow", "refresh-slow", "refresh-slow"]);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Ended now: it serves the next minute, with the sign-in it described; after it, a new one.
    now = 250_000;
    expect(await refresh(command)).toEqual(account);
    expect(runs).toBe(1);
    now = 320_000;
    const next = refresh(command);
    expect(runs).toBe(2);
    finish();
    await next;
  });

  it("gives up on a refresh that never ends, so the next start may try again", async () => {
    let runs = 0;
    const problems: string[] = [];
    const refresh = signInRefresher({
      refresh: () => {
        runs += 1;
        return new Promise(() => undefined);
      },
      waitMs: 10,
      abandonMs: 50,
      problem: (what) => problems.push(what),
    });
    await refresh(command);
    await refresh(command);
    expect(runs).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(problems).toContain("refresh-abandoned");
    await refresh(command);
    expect(runs).toBe(2);
  });

  it("lets the start go on when the refresh failed", async () => {
    const problems: string[] = [];
    const failing = signInRefresher({
      refresh: () => Promise.reject(new Error("no")),
      problem: (what) => problems.push(what),
    });
    await expect(failing(command)).resolves.toBeNull();
    expect(problems).toEqual(["refresh-failed"]);
  });
});

describe("the sign-in's broker (ADR 063)", () => {
  it("tells who is signed in from the refresh when the confined CLI, given a token alone, cannot", async () => {
    const detect = (signIn: Record<string, unknown> | null) =>
      createClaudeProvider({
        locate: async () => ({
          executable: launcher,
          env: { PATH: process.env["PATH"] ?? "", HOME: dir, FAKE_CLAUDE_MODE: "token-only" },
        }),
        detectTimeoutMs: 5_000,
        confine: ({ executable, args, env }) => ({ executable, args, env, signIn }),
      }).detect();
    expect((await detect(null)).state).toBe("signed-out");
    const ready = await detect({
      email: "vous@exemple.fr",
      subscriptionType: "Claude Max",
      apiProvider: "firstParty",
    });
    expect(ready.state).toBe("ready");
    expect(ready.account).toEqual({
      email: "vous@exemple.fr",
      plan: "Claude Max",
      kind: "personal",
    });
  });

  const stored = (expiresAt: number) =>
    JSON.stringify({
      claudeAiOauth: { accessToken: "ACCESS", refreshToken: "REFRESH", expiresAt },
    });

  it("finds Claude Code's own keychain item, as it names it", () => {
    expect(claudeKeychainItem({ USER: "teo" })).toEqual({
      service: "Claude Code-credentials",
      account: "teo",
    });
    expect(
      claudeKeychainItem({ USER: "teo", CLAUDE_CONFIG_DIR: "/Users/teo/.opai/claude" }),
    ).toEqual({
      service: `Claude Code-credentials-${createHash("sha256").update("/Users/teo/.opai/claude").digest("hex").slice(0, 8)}`,
      account: "teo",
    });
    expect(claudeKeychainItem({ USER: "a b" }).account).toBe("claude-code-user");
  });

  it("keeps the access token alone, never the refresh token, and none expired", async () => {
    const asked: (readonly string[])[] = [];
    const token = await readClaudeAccessToken(
      { USER: "teo", HOME: "/Users/teo" },
      {
        now: () => 1_000,
        security: async (args) => {
          asked.push(args);
          return `${stored(2_000)}\n`;
        },
      },
    );
    expect(token).toBe("ACCESS");
    expect(asked).toEqual([
      ["find-generic-password", "-a", "teo", "-w", "-s", "Claude Code-credentials"],
    ]);
    expect(accessTokenOf(stored(500), 1_000)).toBeNull();
    // `security -w` prints what it cannot show as hex.
    expect(accessTokenOf(Buffer.from(stored(2_000)).toString("hex"), 1_000)).toBe("ACCESS");
    expect(accessTokenOf("not json", 1_000)).toBeNull();
  });

  it("falls back on the configuration folder's file, and has none when nothing is kept", async () => {
    const env = { USER: "teo", CLAUDE_CONFIG_DIR: "/cfg" };
    const read: string[] = [];
    expect(
      await readClaudeAccessToken(env, {
        now: () => 1_000,
        security: async () => null,
        readFile: async (path) => {
          read.push(path);
          return stored(2_000);
        },
      }),
    ).toBe("ACCESS");
    expect(read).toEqual(["/cfg/.credentials.json"]);
    expect(
      await readClaudeAccessToken(env, { security: async () => null, readFile: async () => null }),
    ).toBeNull();
  });
});
