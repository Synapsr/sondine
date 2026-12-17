import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AssistantEvent } from "./contract.ts";

// A CLI that closed its input breaks the pipe Sondine writes to (EPIPE),
// whether it exited or still runs. That is a failure, said at once: never an
// unhandled error (it would end core), never a question lost while the
// window waits. Made certain here: the first write to the CLI's stdin fails
// with EPIPE, the CLI still alive.

/** For each first write: whether something listened for the pipe's error then. */
const handled: boolean[] = [];
/** Every CLI started: none outlives the tests. */
const started: ChildProcess[] = [];

vi.mock("./processes.ts", async (original) => {
  const actual = await original<typeof import("./processes.ts")>();
  return {
    ...actual,
    startProcess: (...args: Parameters<typeof actual.startProcess>) => {
      const child = actual.startProcess(...args);
      started.push(child);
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
  // A CLI that stays, its stdin unread.
  launcher = join(dir, "claude");
  writeFileSync(launcher, "#!/bin/sh\nexec /bin/sleep 30\n");
  chmodSync(launcher, 0o755);
});
afterAll(async () => {
  for (const child of started.splice(0)) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const exited = new Promise<void>((done) => child.once("exit", () => done()));
    child.kill("SIGKILL");
    await exited;
  }
  rmSync(dir, { recursive: true, force: true });
});

const locate = async () => ({ executable: launcher, env: { PATH: "/usr/bin:/bin", HOME: dir } });

describe("a CLI alive, its input closed before Sondine wrote", () => {
  it("fails detection at once, not at its deadline", async () => {
    handled.length = 0;
    const startedAt = Date.now();
    const status = await createClaudeProvider({ locate, detectTimeoutMs: 5_000 }).detect();
    expect(status.state).toBe("failed");
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(handled).toEqual([true]);
  });

  it("fails the turn, its question not lost: the session takes no more", async () => {
    handled.length = 0;
    const events: AssistantEvent[] = [];
    let session: ReturnType<ReturnType<typeof createClaudeProvider>["open"]> | null = null;
    const ended = new Promise<void>((done) => {
      session = createClaudeProvider({ locate }).open(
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
    expect(events.at(-1)).toEqual({
      type: "failed",
      failure: { code: "crashed", message: "Claude Code stopped reading." },
    });
    expect(handled).toEqual([true]);
    // Ended, not waiting on a turn that will never come.
    expect(() => session!.send("Encore ?")).toThrow("This session has ended.");
  });

  it("fails the journal's request at once, not at its deadline", async () => {
    handled.length = 0;
    const engine = createClaudeTextEngine({
      locate,
      model: "haiku",
      effort: null,
      workDirectory: dir,
      requestDeadlineMs: 5_000,
    });
    const startedAt = Date.now();
    await expect(
      engine.generate({
        id: "journal-1-0",
        system: "Sort the commitments.",
        user: "[1] 10:00 P1: bonjour",
        schema: { type: "object" },
        maxOutputTokens: 64,
      }),
    ).rejects.toMatchObject({ code: "crashed", reason: "stdin" });
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(handled).toEqual([true]);
  });
});
