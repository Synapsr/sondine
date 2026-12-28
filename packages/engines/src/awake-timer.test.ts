import { afterEach, describe, expect, it, vi } from "vitest";
import { AWAKE_STEP_MS, awakeTimeout } from "./awake-timer.ts";

/** The process does not run, as during a sleep: its timers come due, and fire only after. */
const freeze = (ms: number) => {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    // Nothing runs meanwhile.
  }
};

const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("awakeTimeout", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fires once its time has passed, in steps", () => {
    vi.useFakeTimers();
    const fire = vi.fn();
    awakeTimeout(fire, 3 * AWAKE_STEP_MS + 1_000);
    vi.advanceTimersByTime(3 * AWAKE_STEP_MS + 999);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10 * AWAKE_STEP_MS);
    expect(fire).toHaveBeenCalledTimes(1);
  });

  it("never fires once cleared", () => {
    vi.useFakeTimers();
    const fire = vi.fn();
    const timer = awakeTimeout(fire, 2 * AWAKE_STEP_MS);
    vi.advanceTimersByTime(AWAKE_STEP_MS + 10);
    timer.clear();
    vi.advanceTimersByTime(10 * AWAKE_STEP_MS);
    expect(fire).not.toHaveBeenCalled();
  });

  it("fires at once for nothing to wait", () => {
    vi.useFakeTimers();
    const fire = vi.fn();
    awakeTimeout(fire, 0);
    vi.advanceTimersByTime(0);
    expect(fire).toHaveBeenCalledTimes(1);
  });

  it("does not count a stretch the process was stopped, unlike setTimeout", async () => {
    const plain = vi.fn();
    const awake = vi.fn();
    setTimeout(plain, 200);
    awakeTimeout(awake, 200, { stepMs: 50 });
    freeze(600);
    await after(20);
    // The plain timer took the stopped 600 ms as its own; the awake one one step of them.
    expect(plain).toHaveBeenCalledTimes(1);
    expect(awake).not.toHaveBeenCalled();
    await after(400);
    expect(awake).toHaveBeenCalledTimes(1);
  });
});
