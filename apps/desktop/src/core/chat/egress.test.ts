import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CoreConfigShape } from "../config";
import { makeChatKeys } from "./chat-keys";
import { chatConfine, closeEgressProxies, egressProxyFor, noteRefusal } from "./egress";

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
