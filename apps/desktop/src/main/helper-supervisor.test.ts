import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { waitUntil } from "../../test/support";
import type { HelperProcessInfo } from "../shared/core-messages";
import { createHelperSupervisor } from "./helper-supervisor";
import { createRestartPolicy } from "./restart-policy";

const dir = mkdtempSync(join(tmpdir(), "sondine-supervisor-"));

// Plain Node scripts stand in for the helper; ELECTRON_RUN_AS_NODE is not involved.
// Once its handlers are in place, a script creates the file named by its
// argument: « running » only says the process was spawned, and a loaded Mac
// may take longer than any grace to start Node.
const ready = "import { writeFileSync } from 'node:fs'; writeFileSync(process.argv[2], '');";
const crashing = join(dir, "crash.mjs");
writeFileSync(crashing, "process.exit(3);\n");
const lifetime = join(dir, "lifetime.mjs");
writeFileSync(
  lifetime,
  `process.stdin.on('end', () => process.exit(0)); process.stdin.resume(); setInterval(() => {}, 1000); ${ready}\n`,
);
// Exits at the end of stdin with what it read: 0 when main said `quit` first, 9 otherwise.
const listening = join(dir, "listening.mjs");
writeFileSync(
  listening,
  `let read = ''; process.stdin.on('data', (d) => (read += d)); process.stdin.on('end', () => process.exit(read.includes('quit') ? 0 : 9)); process.stdin.resume(); setInterval(() => {}, 1000); ${ready}\n`,
);
const stubborn = join(dir, "stubborn.mjs");
writeFileSync(stubborn, `process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); ${ready}\n`);
// Present but not executable: spawn fails with EACCES and never emits `exit`.
const notExecutable = join(dir, "not-executable");
writeFileSync(notExecutable, "#!/bin/sh\nexit 0\n");
chmodSync(notExecutable, 0o644);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Generous: a deadline here only ends a test that went wrong, it measures nothing. */
const PATIENCE_MS = 30_000;

type Supervisor = ReturnType<typeof createHelperSupervisor>;

/** Every supervisor a test started, stopped after it whatever happened. */
const started: Supervisor[] = [];

afterEach(async () => {
  for (const supervisor of started.splice(0)) {
    if (supervisor.info().state === "stopped") continue;
    // The helper it still tracks, alive: no pid of a process already gone.
    const pid = supervisor.info().pid;
    let stopped = false;
    // A stop retires the supervisor: nothing restarts the helper after it.
    void supervisor.stop().then(() => (stopped = true));
    try {
      await waitUntil(() => stopped, { label: "the stop after the test", timeoutMs: PATIENCE_MS });
    } catch {
      // A supervisor that cannot stop it: only its own child, by its pid, while still tracked.
      if (pid !== null && supervisor.info().pid === pid) process.kill(pid, "SIGKILL");
    }
  }
}, 2 * PATIENCE_MS);

let helpers = 0;

/**
 * `stopGraceMs`: how long a stop waits for the helper before signals. A test
 * of a helper that exits by itself gives it plenty, as none measures time.
 */
function supervise(script: string, { policyMs = 5, stopGraceMs = 10_000 } = {}) {
  const states: HelperProcessInfo[] = [];
  const readyFile = join(dir, `ready-${(helpers += 1)}`);
  const supervisor = createHelperSupervisor({
    command: { executable: process.execPath, args: [script, readyFile] },
    onChange: (info) => states.push(info),
    policy: createRestartPolicy({ minDelayMs: policyMs, maxDelayMs: policyMs * 4 }),
    stopGraceMs,
  });
  started.push(supervisor);
  /** The helper runs its handlers: what a stop then does no longer depends on how fast it started. */
  const ready = () =>
    waitUntil(() => existsSync(readyFile), { label: "helper ready", timeoutMs: PATIENCE_MS });
  return { supervisor, states, ready };
}

describe("helper supervisor", { timeout: 2 * PATIENCE_MS }, () => {
  it("restarts a crashing helper with backoff and reports a crash loop", async () => {
    const { supervisor, states } = supervise(crashing);
    supervisor.start();
    await waitUntil(() => states.some((s) => s.state === "crash-loop"), {
      label: "crash loop",
      timeoutMs: PATIENCE_MS,
    });
    await supervisor.stop();
    const loop = states.find((s) => s.state === "crash-loop");
    expect(loop?.restarts).toBe(3);
    expect(loop?.lastExit?.code).toBe(3);
    expect(states.at(-1)?.state).toBe("stopped");
  });

  it("stops a helper by closing its stdin (the lifetime pipe)", async () => {
    const { supervisor, states, ready } = supervise(lifetime);
    supervisor.start();
    await ready();
    const pid = supervisor.info().pid;
    expect(pid).toBeTypeOf("number");
    await supervisor.stop();
    expect(states.at(-1)).toMatchObject({ state: "stopped", lastExit: { code: 0, signal: null } });
    expect(() => process.kill(pid ?? 0, 0)).toThrow();
  });

  it("says `quit` on the lifetime pipe before letting the helper go, so it relaunches nothing", async () => {
    const { supervisor, states, ready } = supervise(listening);
    supervisor.start();
    await ready();
    await supervisor.stop();
    expect(states.at(-1)).toMatchObject({ state: "stopped", lastExit: { code: 0 } });
  });

  it("escalates to signals when the helper ignores its stdin", async () => {
    // It ignores its stdin, then SIGTERM: a short grace keeps the test quick.
    const { supervisor, states, ready } = supervise(stubborn, { stopGraceMs: 200 });
    supervisor.start();
    await ready();
    // Without SIGKILL the stop would never end: it fails instead of hanging.
    let stopped = false;
    void supervisor.stop().then(() => (stopped = true));
    await waitUntil(() => stopped, { label: "the stop", timeoutMs: PATIENCE_MS });
    expect(states.at(-1)).toMatchObject({ state: "stopped", lastExit: { signal: "SIGKILL" } });
  });

  it("retries a helper that fails to spawn, and stops without waiting for it", async () => {
    const states: HelperProcessInfo[] = [];
    const supervisor = createHelperSupervisor({
      command: { executable: notExecutable, args: [] },
      onChange: (info) => states.push(info),
      policy: createRestartPolicy({ minDelayMs: 5, maxDelayMs: 20 }),
    });
    supervisor.start();
    await waitUntil(() => states.some((s) => s.state === "crash-loop"), { label: "crash loop" });
    expect(states.find((s) => s.state === "restarting")).toMatchObject({ pid: null });
    await supervisor.stop();
    expect(states.at(-1)).toMatchObject({ state: "stopped", pid: null });
  });

  it("resolves stop() for a helper whose spawn has not failed yet", async () => {
    const failing = createHelperSupervisor({
      command: { executable: notExecutable, args: [] },
      onChange: () => undefined,
    });
    failing.start();
    // Stopping before the spawn error arrives must still settle.
    await failing.stop();
    expect(failing.info().state).toBe("stopped");
  });

  it("waits for a missing executable instead of crash-looping", async () => {
    const states: HelperProcessInfo[] = [];
    const supervisor = createHelperSupervisor({
      command: { executable: join(dir, "absent"), args: [] },
      onChange: (info) => states.push(info),
    });
    supervisor.start();
    expect(states.at(-1)).toMatchObject({ state: "missing", restarts: 0 });
    await supervisor.stop();
  });
});
