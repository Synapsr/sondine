import { spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { STRAY_WORKER_SCRIPT } from "./fake-engine";
import { waitUntil } from "./support";

// The stray worker stands for one a killed core left behind; the test that
// spawned it must not leave it behind in turn when it is interrupted.

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

// A test process: spawns the stray worker as `straySpeechWorker` does, prints its pid, idles.
const PARENT = `
const worker = require("node:child_process").spawn(
  process.execPath,
  ["-e", process.argv[1], "worker", "weights.gguf"],
  { stdio: ["pipe", "ignore", "ignore"] },
);
console.log(worker.pid);
setInterval(() => {}, 1000);
`;

describe("the stray speech worker", () => {
  it("dies with the test process that spawned it", async () => {
    const parent = spawn(process.execPath, ["-e", PARENT, STRAY_WORKER_SCRIPT], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    cleanups.push(() => void parent.kill("SIGKILL"));
    const [line]: unknown[] = await once(parent.stdout, "data");
    const pid = Number(String(line).trim());
    expect(pid).toBeGreaterThan(0);
    cleanups.push(() => {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    });
    expect(alive(pid)).toBe(true);

    // An interrupted run: the test process is killed, nothing cleans up after it.
    parent.kill("SIGKILL");
    await once(parent, "exit");
    await waitUntil(() => !alive(pid), { label: "the worker exits", timeoutMs: 10_000 });
  });
});
