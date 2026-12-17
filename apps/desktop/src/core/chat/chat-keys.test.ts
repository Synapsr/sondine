import { spawn, type ChildProcess } from "node:child_process";
import { groupSignal } from "@sondine/engines";
import { afterEach, describe, expect, it } from "vitest";
import { makeChatKeys } from "./chat-keys";

// The app's stop and the endpoint's holds (ADR 063): one deadline for the
// discussions' closing and their processes' exit, then SIGKILL to those
// still given the port, waited for, before the endpoint may close.

/** Every child a test started: none outlives it, whatever the test found. */
const children: ChildProcess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const exited = new Promise<void>((done) => child.once("exit", () => done()));
    child.kill("SIGKILL");
    await exited;
  }
});

/** A confined CLI deaf to SIGTERM, in its own process group as startProcess starts it. */
async function deafCli() {
  const child = spawn(
    process.execPath,
    [
      "-e",
      "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); process.stdout.write('ready')",
    ],
    { stdio: ["ignore", "pipe", "ignore"], detached: true },
  );
  children.push(child);
  await new Promise<void>((done) => child.stdout.once("data", () => done()));
  return child;
}

describe("the app's stop and the endpoint's holds", () => {
  it("ends at the deadline when the closing never does: SIGKILL, then the exit waited for", async () => {
    const keys = makeChatKeys(true);
    const child = await deafCli();
    const hold = keys.holdEndpoint();
    hold.started(groupSignal(child));
    child.once("exit", () => hold.release());
    // A discussions' service whose closing never ends.
    keys.setSessionCloser(() => new Promise<void>(() => undefined));
    const startedAt = Date.now();
    await keys.closeSessions(300, 2_000);
    expect(Date.now() - startedAt).toBeLessThan(1_500);
    expect(child.signalCode).toBe("SIGKILL");
    expect(keys.endpointHolds()).toBe(0);
  });

  it("gives the port to no new process once the stop began, and ends one that starts past the deadline", async () => {
    const keys = makeChatKeys(true);
    // A start under way: its hold taken, its process not yet running.
    const late = keys.holdEndpoint();
    const stopping = keys.closeSessions(100, 2_000);
    expect(() => keys.holdEndpoint()).toThrow("Sondine is stopping.");
    await new Promise((done) => setTimeout(done, 200));
    const child = await deafCli();
    child.once("exit", () => late.release());
    late.started(groupSignal(child));
    await stopping;
    expect(child.signalCode).toBe("SIGKILL");
    expect(keys.endpointHolds()).toBe(0);
  });
});
