import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CODEX_ROOTS, codexTextArguments } from "@sondine/engines";
import type { CoreConfigShape } from "../config";
import { makeChatKeys } from "./chat-keys";
import {
  antigravityAskConfine,
  chatConfine,
  closeEgressProxies,
  codexConfine,
  egressProxyFor,
  noteRefusal,
} from "./egress";

// The sweep of the real `tmpdir()/app.sondine.confined`, watched: a
// test's detection or start must never reach it (only the core's start
// does, through `aiProviders`).
const realSweep = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@sondine/engines", async (original) => {
  const actual = await original<typeof import("@sondine/engines")>();
  return {
    ...actual,
    // Counted, never run: even a wrong test leaves the real folder alone.
    sweepConfinedFolders: () => {
      realSweep.calls += 1;
      return 0;
    },
  };
});

// The proxy's refusals in the core's log (ADR 063): a fixed reason and a
// count, never what was asked (a host name can carry what was read).

afterEach(() => vi.restoreAllMocks());

describe("the proxy's refusals in the log", () => {
  it("writes a fixed reason and a count, never what was asked", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    noteRefusal("host");
    noteRefusal("host");
    noteRefusal("key");
    const lines = warn.mock.calls.map((call) => String(call[0]));
    expect(lines[0]).toContain('confine.refused {"reason":"host","count":1}');
    expect(lines[1]).toContain('confine.refused {"reason":"host","count":2}');
    expect(lines[2]).toContain('confine.refused {"reason":"key","count":1}');
  });
});

describe("« Demander »'s confinement and the endpoint's port (ADR 063)", () => {
  afterEach(() => closeEgressProxies());
  // No confined start sweeps the real folder: the core's start does, once.
  afterEach(() => expect(realSweep.calls).toBe(0));
  const config = { updates: { blocked: null, testFeed: null } } as unknown as CoreConfigShape;
  const outside = {
    refresh: async () => null,
    readToken: async () => null,
  };
  const command = {
    executable: "/bin/echo",
    args: [],
    workDirectory: tmpdir(),
    env: { PATH: "/usr/bin:/bin", HOME: tmpdir() },
  };

  it("holds the endpoint's port from the start until the process gave it back", async () => {
    const root = mkdtempSync(join(tmpdir(), "sondine-chat-confine-"));
    try {
      const keys = makeChatKeys(true);
      keys.setEndpoint("http://127.0.0.1:4321/mcp");
      const confine = chatConfine(config, keys, { ...outside, parent: join(root, "runs") })!;
      const started = await confine(command);
      expect(keys.endpointHolds()).toBe(1);
      expect(started.args[1]).toContain('(remote tcp4 "localhost:4321")');
      started.release?.();
      expect(keys.endpointHolds()).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("leaves no hold when the confinement cannot even be made", async () => {
    const root = mkdtempSync(join(tmpdir(), "sondine-chat-confine-"));
    try {
      const keys = makeChatKeys(true);
      keys.setEndpoint("http://127.0.0.1:4321/mcp");
      // A file where the runs' parent should be: no folder can be made.
      const parent = join(root, "runs");
      writeFileSync(parent, "");
      const confine = chatConfine(config, keys, { ...outside, parent })!;
      await expect(confine(command)).rejects.toThrow();
      expect(keys.endpointHolds()).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("gives the hold back when the confinement's own cleanup throws", async () => {
    const keys = makeChatKeys(true);
    keys.setEndpoint("http://127.0.0.1:4321/mcp");
    const confine = chatConfine(config, keys, {
      ...outside,
      confinement: () => (given) => ({
        executable: given.executable,
        args: given.args,
        env: given.env,
        release: () => {
          throw new Error("the run folder would not go");
        },
      }),
    })!;
    const started = await confine(command);
    expect(keys.endpointHolds()).toBe(1);
    expect(() => started.release?.()).toThrow("the run folder would not go");
    expect(keys.endpointHolds()).toBe(0);
  });
});

describe("one egress proxy per provider's hosts (ADR 063)", () => {
  afterEach(() => closeEgressProxies());

  it("shares a proxy between starts for the same hosts, never between providers", async () => {
    const claude = await egressProxyFor(["api.anthropic.com"]);
    expect(await egressProxyFor(["api.anthropic.com"])).toBe(claude);
    const other = await egressProxyFor(["chatgpt.com"]);
    expect(other).not.toBe(claude);
    expect(other.port).not.toBe(claude.port);
  });
});

describe("Codex's journal in production: none of the check's own (ADR 063)", () => {
  afterEach(() => closeEgressProxies());
  afterEach(() => expect(realSweep.calls).toBe(0));
  const config = { updates: { blocked: null, testFeed: null } } as unknown as CoreConfigShape;

  it("trusts macOS's roots alone, reaches no port of this Mac, and is never pointed at an imitation", async () => {
    const parent = mkdtempSync(join(tmpdir(), "sondine-codex-production-"));
    try {
      const confine = codexConfine(config, {
        signIn: async () => ({
          accessToken: "synthetic.token.x",
          accountId: "account",
          expiresAtMs: null,
          lastRefreshMs: null,
        }),
        parent,
      });
      if (confine === undefined) throw new Error("no confinement");
      const args = codexTextArguments({ model: "gpt-test", effort: null }, { system: "Sort." });
      const command = await confine({
        executable: "/bin/echo",
        args,
        workDirectory: parent,
        env: { PATH: "/usr/bin:/bin", HOME: parent, SSL_CERT_FILE: "/tmp/elsewhere.pem" },
      });
      try {
        expect(command.env["SSL_CERT_FILE"]).toBe(CODEX_ROOTS);
        // No direct port of this Mac: everything goes through the proxy.
        expect(command.env["NO_PROXY"]).toBe("");
        const launched = command.args.join(" ");
        for (const imitation of ["chatgpt_base_url", "model_provider", "127.0.0.1:"]) {
          expect(launched.replace(/127\.0\.0\.1:\d+\)/gu, "")).not.toContain(imitation);
        }
      } finally {
        command.release?.();
      }
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("leaves the authority, the imitation and the options pointing at it to the check alone", () => {
    const sources = resolve(import.meta.dirname, "../../../../../packages/engines/src/assistants");
    const naming = (pattern: RegExp) =>
      readdirSync(sources)
        .filter((name) => name.endsWith(".ts") && !name.includes(".test."))
        .filter((name) => pattern.test(readFileSync(join(sources, name), "utf8")));
    expect(naming(/chatgpt_base_url|model_provider/u)).toEqual(["codex-check.ts"]);
    // An authority of its own: the check's, and Antigravity's gate's, made for each pass (ADR 063).
    expect(naming(/\/usr\/bin\/openssl/u)).toEqual(["antigravity-gate.ts", "codex-check.ts"]);
  });
});

describe("« Demander » with Antigravity: the session's confinement (ADR 063)", () => {
  const config = { updates: { blocked: null, testFeed: null } } as unknown as CoreConfigShape;
  const mcp = {
    url: "http://127.0.0.1:9/mcp",
    key: "SYNTHETIC",
    server: "sondine",
    tools: new Set(["search_transcripts"]),
  };

  it("starts a gate reaching Sondine's server with Antigravity's MCP tools alone, the endpoint held until released", async () => {
    const parent = mkdtempSync(join(tmpdir(), "sondine-agy-ask-confine-"));
    try {
      const runs = join(parent, "runs");
      mkdirSync(runs, { mode: 0o700 });
      let holds = 0;
      const keys = {
        holdEndpoint: () => {
          holds += 1;
          return { started: () => undefined, release: () => (holds -= 1) };
        },
      };
      const asked: unknown[] = [];
      const confine = antigravityAskConfine(config, keys, mcp, {
        parent: runs,
        startGate: async (options) => {
          asked.push({ tools: [...options.allowedTools].sort(), mcp: options.mcp });
          return {
            port: 4,
            baseUrl: "http://127.0.0.1:4/P",
            proxyUrl: "http://sondine:k@127.0.0.1:4",
            certificate: "-----BEGIN CERTIFICATE-----\nX\n-----END CERTIFICATE-----\n",
            close: async () => undefined,
          };
        },
      })!;
      const run = await confine({
        executable: "/usr/local/bin/agy",
        args: [],
        workDirectory: parent,
        env: { HOME: parent },
      });
      expect(asked).toEqual([
        { tools: ["call_mcp_tool", "list_resources", "manage_task", "read_resource"], mcp },
      ]);
      expect(holds).toBe(1);
      // The CLI reaches the gate's port alone, never the endpoint's.
      expect(run.args[1]).toContain('(remote tcp4 "localhost:4")');
      expect(run.args[1]).not.toContain('"localhost:9"');
      run.release?.();
      expect(holds).toBe(0);
      // A gate that cannot start gives the endpoint back.
      const failing = antigravityAskConfine(config, keys, mcp, {
        parent: runs,
        startGate: async () => {
          throw new Error("no gate");
        },
      })!;
      await expect(
        failing({
          executable: "/usr/local/bin/agy",
          args: [],
          workDirectory: parent,
          env: { HOME: parent },
        }),
      ).rejects.toThrow("no gate");
      expect(holds).toBe(0);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});
