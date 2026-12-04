// Counts the window's React renders while nothing is clicked: on Today, then
// on an invented two-hour call, the app idling as it does all day (status
// updates from core, the live text, the clock). Fewer commits and components
// rendered for the same screen is less work for nothing. Runs the production
// build on a fresh data folder seeded with invented conversations (seed.ts,
// long-call.ts) and fake audio hardware; numbers go to stdout as JSON.
//
// Usage: node scripts/ux/render-perf.ts [--seconds 60]

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import type { Page } from "./cdp.ts";
import { launch, run, stopRuns } from "./launch.ts";
import { HOOK } from "./react-renders.ts";

const { values } = parseArgs({ options: { seconds: { type: "string", default: "60" } } });
const seconds = Number(values.seconds);

async function idle(page: Page) {
  await sleep(3_000);
  await page.eval("window.__perf.reset(); window.__perf.counting = true");
  await sleep(seconds * 1_000);
  await page.eval("window.__perf.counting = false");
  const read = await page.eval<{ commits: number; renders: Record<string, number> }>(
    "window.__perf.read()",
  );
  const total = Object.values(read.renders).reduce((sum, count) => sum + count, 0);
  return {
    commits: read.commits,
    componentsRendered: total,
    top: Object.fromEntries(Object.entries(read.renders).slice(0, 10)),
  };
}

const data = mkdtempSync(join(tmpdir(), "sondine-renders-"));
/** Stops the app, from the moment it is started. */
let stopApp: (() => Promise<void>) | null = null;
/** Stops the app and removes its data folder, once, whatever ends the script. */
let cleaning: Promise<void> | null = null;
const cleanUp = () =>
  (cleaning ??= (async () => {
    await stopRuns();
    await stopApp?.();
    rmSync(data, { recursive: true, force: true, maxRetries: 5 });
  })());
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void cleanUp().finally(() => process.exit(130));
  });
}
try {
  await run("node", ["scripts/ux/seed.ts", data]);
  const call = Number((await run("node", ["scripts/ux/long-call.ts", data])).trim());
  const { page } = await launch({
    data,
    preview: true,
    beforeLoad: HOOK,
    onStarted: (stop) => {
      stopApp = stop;
    },
  });
  await page.go("/");
  const today = await idle(page);
  await page.eval(`location.hash = "#/episode/${call}"`);
  await page.waitFor("document.querySelectorAll('[data-segment-id]').length > 0", 30_000);
  const episode = await idle(page);
  console.log(JSON.stringify({ seconds, today, episode }, null, 2));
  page.close();
} finally {
  await cleanUp();
}
