// A deadline counts the time this Mac was awake, never its sleep.
//
// Node's timers follow libuv's clock, which on macOS is `mach_continuous_time`
// (libuv 1.39 and later, `src/unix/darwin.c`): it keeps counting while the Mac
// sleeps. A plain `setTimeout` armed as the Mac goes to sleep fires on its first
// wake, the night counted as compute: a DiCoW request of 23 s failed with
// `deadline` that way, twice, and a readable pass with `timeout` (2026-12-26).
//
// An awake timer waits in steps of at most `AWAKE_STEP_MS` and counts each step
// as the time it asked for, however late it ends. A step that ends after a
// sleep counts its own length only, so each sleep adds `AWAKE_STEP_MS` at most.
// No clock is read: there is none in Node that stops during sleep. A worker that
// really hangs is still stopped after its deadline of awake time; the event
// loop's own lateness is not counted, which only delays it.

/** The longest step: what one sleep may add to a deadline at most. */
export const AWAKE_STEP_MS = 5_000;

export interface AwakeTimer {
  /** Stops it; it never fires afterwards. */
  clear(): void;
}

/** Calls `fire` once `ms` of awake time have passed. */
export function awakeTimeout(
  fire: () => void,
  ms: number,
  options: {
    readonly unref?: boolean;
    /** Tests: a shorter step than `AWAKE_STEP_MS`. */
    readonly stepMs?: number;
  } = {},
): AwakeTimer {
  const stepMs = options.stepMs ?? AWAKE_STEP_MS;
  let left = ms;
  let timer: NodeJS.Timeout | undefined;
  const step = () => {
    const wait = Math.max(0, Math.min(left, stepMs));
    timer = setTimeout(() => {
      left -= wait;
      if (left > 0) step();
      else {
        timer = undefined;
        fire();
      }
    }, wait);
    if (options.unref === true) timer.unref();
  };
  step();
  return {
    clear() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}
