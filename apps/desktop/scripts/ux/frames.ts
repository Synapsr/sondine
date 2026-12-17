// Frame intervals and long tasks in the window while something happens, for
// the UX measurement scripts.

import type { Page } from "./cdp.ts";

const round = (ms: number) => Math.round(ms * 10) / 10;

/** Frame intervals and long tasks while `during` runs. */
export async function frames(page: Page, during: () => Promise<void>) {
  await page.eval(`(() => {
    const state = { stamps: [], long: [], on: true };
    window.__frames = state;
    const tick = (t) => { if (!state.on) return; state.stamps.push(t); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    state.observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) state.long.push(entry.duration);
    });
    state.observer.observe({ type: "longtask" });
  })()`);
  await during();
  const { stamps, long } = await page.eval<{ stamps: number[]; long: number[] }>(`(() => {
    const state = window.__frames;
    state.on = false;
    state.observer.disconnect();
    return { stamps: state.stamps, long: state.long };
  })()`);
  const gaps = stamps.slice(1).map((t, i) => t - (stamps[i] ?? t));
  const sorted = gaps.toSorted((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  return {
    frames: gaps.length,
    p50: round(at(0.5)),
    p95: round(at(0.95)),
    max: round(sorted.at(-1) ?? 0),
    // A 60 Hz frame is 16.7 ms: over 25 ms, at least one frame was missed.
    missed: gaps.filter((gap) => gap > 25).length,
    longTasks: long.length,
    longTaskMs: round(long.reduce((sum, ms) => sum + ms, 0)),
  };
}
