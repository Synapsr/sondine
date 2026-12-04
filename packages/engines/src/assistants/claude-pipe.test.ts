import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AssistantEvent } from "./contract.ts";

// A CLI gone at once breaks the pipe Sondine writes to (EPIPE). Its exit
// says what happened; the broken pipe must never be an unhandled error,
// which would end core. Made certain here: the first write to the CLI's
// stdin fails with EPIPE, as when the CLI closed it before Sondine wrote.

/** For each first write: whether something listened for the pipe's error then. */
const handled: boolean[] = [];

vi.mock("./processes.ts", async (original) => {
  const actual = await original<typeof import("./processes.ts")>();
  return {
    ...actual,
    startProcess: (...args: Parameters<typeof actual.startProcess>) => {
      const child = actual.startProcess(...args);
      const write = child.stdin.write.bind(child.stdin);
      let first = true;
      child.stdin.write = ((...written: Parameters<typeof write>) => {
        if (!first) return write(...written);
        first = false;
        handled.push(child.stdin.listenerCount("error") > 0);
        const broken = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
        child.stdin.destroy(broken);
        return false;
      }) as typeof child.stdin.write;
      return child;
    },
  };
});

const { createClaudeProvider } = await import("./claude.ts");
const { createClaudeTextEngine } = await import("./claude-text.ts");

let dir: string;
let launcher: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sondine-claude-pipe-test-"));
  // A CLI that leaves at once, its stdin unread.
  launcher = join(dir, "claude");
  writeFileSync(launcher, "#!/bin/sh\nexit 0\n");
  chmodSync(launcher, 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const locate = async () => ({ executable: launcher, env: { PATH: "/usr/bin:/bin", HOME: dir } });

describe("a CLI that broke its pipe before Sondine wrote", () => {
  it("fails detection, the broken pipe handled", async () => {
    handled.length = 0;
    const status = await createClaudeProvider({ locate, detectTimeoutMs: 2_000 }).detect();
    expect(status.state).toBe("failed");
    expect(handled).toEqual([true]);
  });

  it("fails the session, the broken pipe handled", async () => {
    handled.length = 0;
    const events: AssistantEvent[] = [];
    const ended = new Promise<void>((done) => {
      const session = createClaudeProvider({ locate }).open(
        {
          model: "opus",
          effort: null,
          instructions: "You are Sondine's assistant.",
          workingDirectory: dir,
          tools: null,
        },
        (event) => {
          events.push(event);
          if (event.type === "failed") done();
        },
      );
      session.send("Bonjour");
    });
    await ended;
    expect(events.at(-1)).toMatchObject({ type: "failed" });
    expect(handled).toEqual([true]);
  });

  it("fails the journal's request, the broken pipe handled", async () => {
    handled.length = 0;
    const engine = createClaudeTextEngine({
      locate,
      model: "haiku",
      effort: null,
      workDirectory: dir,
      requestDeadlineMs: 2_000,
    });
    await expect(
      engine.generate({
        id: "journal-1-0",
        system: "Sort the commitments.",
        user: "[1] 10:00 P1: bonjour",
        schema: { type: "object" },
        maxOutputTokens: 64,
      }),
    ).rejects.toThrow();
    expect(handled).toEqual([true]);
  });
});
