// What the window's look costs: frames while a long transcript scrolls and
// while the calendar is swiped, the renderer's and the GPU process's CPU while
// Today idles, while a row's play mark is hovered, and while the Cloud's bar
// moves in the sidebar (window in front, and behind another app), and
// pictures of that bar at fixed times. Runs the
// production build on a fresh data folder of invented conversations
// (seed.ts, long-call.ts) with fake audio hardware; numbers go to stdout as
// JSON, pictures to --shots when given.
//
// Usage: node scripts/ux/visual-perf.ts [--shots <dir>]

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import type { Page } from "./cdp.ts";
import { frames } from "./frames.ts";
import { launch, run, stopRuns } from "./launch.ts";

const { values } = parseArgs({ options: { shots: { type: "string" } } });

/** CPU seconds used so far by the app's renderer and GPU processes (its own process group). */
function cpuByType(pgid: number): { renderer: number; gpu: number } {
  const out = execFileSync("ps", ["-o", "time=,args=", "-g", String(pgid)], { encoding: "utf8" });
  const total = { renderer: 0, gpu: 0 };
  for (const line of out.split("\n")) {
    const match = /^\s*(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\s+(.*)$/u.exec(line);
    if (match === null) continue;
    const seconds = Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    const args = match[4] ?? "";
    if (args.includes("--type=renderer")) total.renderer += seconds;
    else if (args.includes("--type=gpu-process")) total.gpu += seconds;
  }
  return total;
}

/** CPU milliseconds per second of the renderer and the GPU process while `during` runs. */
async function cpu(
  pgid: number,
  seconds: number,
  during: () => Promise<void> = () => sleep(seconds * 1000),
) {
  const before = cpuByType(pgid);
  await during();
  const after = cpuByType(pgid);
  const rate = (a: number, b: number) => Math.round(((b - a) * 1000) / seconds);
  return {
    rendererMsPerS: rate(before.renderer, after.renderer),
    gpuMsPerS: rate(before.gpu, after.gpu),
  };
}

async function center(page: Page, selector: string) {
  return page.eval<{ x: number; y: number }>(`(() => {
    const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
}

/** A steady trackpad scroll down then up the transcript. */
async function scrollTranscript(page: Page) {
  const box = await center(page, "#main");
  for (const direction of [1, -1]) {
    for (let step = 0; step < 120; step += 1) {
      await page.wheel(box.x, box.y, direction * 120);
      await sleep(16);
    }
  }
}

/** Five sideways swipes of the calendar, past its page turn and back. */
async function swipeCalendar(page: Page) {
  const box = await center(page, "#main");
  for (let swipe = 0; swipe < 5; swipe += 1) {
    for (let step = 0; step < 20; step += 1) {
      await page.wheel(box.x, box.y, 0, swipe % 2 === 0 ? 12 : -12);
      await sleep(16);
    }
    // Fingers lifted: the wheel quiet, the page springs or turns.
    await sleep(700);
  }
}

const CLOUD_BAR = `(() => {
  const host = document.querySelector("aside, nav") ?? document.body;
  const meter = document.createElement("div");
  meter.id = "measured-cloud-bar";
  meter.className = "h-s overflow-hidden rounded-[calc(var(--radius-xs)/2)] bg-neutral-3";
  meter.style.cssText = "width: 200px; margin: 8px;";
  const bar = document.createElement("div");
  bar.className = "cloud-bar h-full rounded-[calc(var(--radius-xs)/2)]";
  bar.style.width = "60%";
  meter.append(bar);
  host.prepend(meter);
})()`;

const data = mkdtempSync(join(tmpdir(), "sondine-visual-"));
/** Stops the app, from the moment it is started. */
let stopApp: (() => Promise<void>) | null = null;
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
  const { page, pgid } = await launch({
    data,
    preview: true,
    onStarted: (stop) => {
      stopApp = stop;
    },
  });
  const report: Record<string, unknown> = {};

  await page.go("/");
  await sleep(3_000);
  report["todayIdle"] = await cpu(pgid, 20);
  const tile = await page.eval<boolean>("document.querySelector('.tile-play') !== null");
  if (tile) {
    // The play mark shows over a row's tile while the pointer is on it.
    const box = await center(page, ".tile-play");
    await page.move(box.x, box.y);
    await sleep(500);
    report["tileHovered"] = await cpu(pgid, 10);
    await page.move(5, 5);
  }

  await page.eval(CLOUD_BAR);
  await sleep(1_000);
  report["cloudBarMoving"] = await cpu(pgid, 20);
  // Behind another app: the root is marked as watchWindowStill (packages/ui) marks it then.
  await page.eval("document.documentElement.setAttribute('data-still', '')");
  await sleep(1_000);
  report["cloudBarWindowBehind"] = await cpu(pgid, 20);
  await page.eval("document.documentElement.removeAttribute('data-still')");
  if (values.shots !== undefined) {
    mkdirSync(values.shots, { recursive: true });
    for (const at of [0, 7_500, 15_000, 30_000, 45_000]) {
      await page.eval(
        `document.getAnimations().forEach((a) => { a.pause(); a.currentTime = ${at}; })`,
      );
      await sleep(300);
      const box = await page.eval<{ x: number; y: number; width: number; height: number }>(`(() => {
        const r = document.getElementById("measured-cloud-bar").getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      })()`);
      writeFileSync(join(values.shots, `cloud-bar-${at}.png`), await page.screenshot());
      writeFileSync(join(values.shots, `cloud-bar-${at}.json`), JSON.stringify(box));
    }
    await page.eval("document.getAnimations().forEach((a) => a.play())");
  }
  await page.eval("document.getElementById('measured-cloud-bar')?.remove()");

  await page.eval(`location.hash = "#/episode/${call}"`);
  await page.waitFor("document.querySelectorAll('[data-segment-id]').length > 0", 30_000);
  await sleep(1_500);
  report["transcriptScroll"] = await frames(page, () => scrollTranscript(page));

  await page.eval(`location.hash = "#/calendar"`);
  await sleep(2_000);
  report["calendarSwipe"] = await frames(page, () => swipeCalendar(page));

  console.log(JSON.stringify(report, null, 2));
  page.close();
} finally {
  await cleanUp();
}
