// Checks that a long conversation's end stays where it belongs (Téo, 0.19.0):
// on invented data, an hour-long call whose front app changes every few
// minutes, opened at its last turns, as « Ouvrir la conversation » does from a
// commitment (`?t=`), and opened plainly then brought to its last turn, as the
// player's follow does. Only `main` may scroll: nothing above it moves, the
// transcript ends just above the player, and `main` keeps a scrollbar. Then
// the page is laid out again just after the arrival (the transcript pushed
// down twice, in a way the browser's scroll anchoring does not make up for, as
// rows mounted again): the turn arrived at stays in sight; unless the user
// scrolled first, whose place is kept. Exits 1 otherwise. Listening stays
// paused, on a data folder of its own.
//
// Usage: pnpm --filter @sondine/desktop ux:long-scroll [--out folder]

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { launch, run } from "./launch.ts";

const { values } = parseArgs({ options: { out: { type: "string" } } });

const RATE = 16_000;
/** More than `main`'s padding under the last turn means a blank. */
const MAX_GAP_PX = 64;

/** Seeds `data` with the hour-long call; its id and its last turn's time. */
async function prepare(data: string) {
  await run("node", ["scripts/ux/seed.ts", data]);

  // An hour of turns, seven voices first (long-call.ts names them), then three.
  let seed = 7;
  const random = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
  const shape: { s: number; e: number; l: string; n: number }[] = [];
  for (let at = 1_500; at < 3_930_000;) {
    const n = 20 + Math.floor(random() * random() * 300);
    const ms = Math.max(1_200, n * 65);
    const l = shape.length < 7 ? "abcdefg"[shape.length] : "abc"[Math.floor(random() * 3)];
    shape.push({ s: at, e: at + ms, l: l ?? "a", n });
    at += ms + Math.floor(random() * 900);
  }
  writeFileSync(join(data, "shape.json"), JSON.stringify(shape));
  const episodeId = Number(
    (await run("node", ["scripts/ux/long-call.ts", data, join(data, "shape.json")])).trim(),
  );
  rmSync(join(data, "shape.json"));

  const sql = (query: string) =>
    execFileSync("sqlite3", [join(data, "sondine.db"), query])
      .toString()
      .trim();
  // The app in front changes every five minutes: each change puts its icon on a turn.
  const [regionId, trackRunId, sampleEnd, wallStart] = sql(
    `SELECT r.id, r.track_run_id, r.sample_end, r.wall_start_ms FROM episode_regions e
     JOIN speech_regions r ON r.id = e.speech_region_id WHERE e.episode_id = ${episodeId}`,
  )
    .split("|")
    .map(Number) as [number, number, number, number];
  const apps = sql("SELECT id FROM apps ORDER BY id LIMIT 3").split("\n").map(Number);
  const spans: string[] = [];
  for (let start = 0, index = 0; start < sampleEnd; index += 1) {
    const end = Math.min(start + 300 * RATE, sampleEnd);
    spans.push(
      `(${regionId}, ${trackRunId}, ${start}, ${end}, ${wallStart + start / 16}, ${wallStart + end / 16}, ${apps[index % apps.length]})`,
    );
    start = end;
  }
  sql(
    `INSERT INTO foreground_spans (speech_region_id, track_run_id, sample_start, sample_end,
       wall_start_ms, wall_end_ms, app_id) VALUES ${spans.join(", ")};
     INSERT OR REPLACE INTO settings (key, value, updated_at_ms)
       VALUES ('capture.paused', '{"microphone":true,"systemAudio":true}', 0);`,
  );
  const lastTurnMs = Number(
    sql(
      `SELECT s.start_ms FROM segments s JOIN episode_analysis a ON a.run_id = s.run_id
       WHERE a.episode_id = ${episodeId} AND a.stage = 'asr' ORDER BY s.start_ms DESC LIMIT 1`,
    ),
  );
  /** A sentence's start, by its segment id. */
  const startOf = (segmentId: number) =>
    Number(sql(`SELECT start_ms FROM segments WHERE id = ${segmentId}`));
  return { episodeId, lastTurnMs, startOf };
}

/** `segmentId`: the sentence arrived at; else the last one. */
const measure = (segmentId?: number) => `(() => {
  const main = document.getElementById("main");
  const above = [];
  for (let element = main.parentElement; element !== null; element = element.parentElement)
    if (element.scrollTop !== 0) above.push(element.tagName + " " + element.scrollTop);
  const last = ${
    segmentId === undefined
      ? `[...document.querySelectorAll("[data-segment-id]")].at(-1)`
      : `document.querySelector('[data-segment-id="${segmentId}"]')`
  }.getBoundingClientRect();
  const box = main.getBoundingClientRect();
  return {
    above,
    scrollable: main.scrollHeight > main.clientHeight,
    mainInCard: box.top >= main.parentElement.getBoundingClientRect().top - 1,
    gap: Math.round(box.bottom - last.bottom),
    turnInView: last.top >= box.top && last.bottom <= box.bottom,
  };
})()`;

interface Measure {
  readonly above: readonly string[];
  readonly scrollable: boolean;
  readonly mainInCard: boolean;
  readonly gap: number;
  readonly turnInView: boolean;
}

const failures: string[] = [];
const data = mkdtempSync(join(tmpdir(), "sls-"));
try {
  const { episodeId, lastTurnMs, startOf } = await prepare(data);
  const { page, stop } = await launch({ data });
  try {
    const center = await page.eval<{ x: number; y: number }>(`(() => {
      const box = document.getElementById("main").getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    // The lowest sentence wholly in view when the conversation opens plainly.
    await page.go(`/episode/${episodeId}`);
    await page.waitFor(`document.querySelectorAll("[data-segment-id]").length > 0`, 30_000);
    await sleep(1_500);
    const low = await page.eval<number>(`(() => {
      const view = document.getElementById("main").getBoundingClientRect();
      const seen = [...document.querySelectorAll("[data-segment-id]")].filter((row) => {
        const box = row.getBoundingClientRect();
        return box.top >= view.top && box.bottom <= view.bottom;
      });
      return Number(seen.at(-1).dataset.segmentId);
    })()`);
    // The transcript pushed down twice, just after the arrival: a padding on
    // its list, an ancestor of every row, which suspends scroll anchoring.
    const late = () =>
      page.eval(`(async () => {
        const list = document.querySelector("[data-segment-id]").closest("ol");
        await new Promise((done) => setTimeout(done, 100));
        list.style.paddingTop = "1200px";
        await new Promise((done) => setTimeout(done, 500));
        list.style.paddingTop = "2400px";
      })()`);
    const ways: readonly {
      readonly name: string;
      readonly route: string;
      /** Right after the arrival. */
      readonly early?: () => Promise<unknown>;
      /** Once the page has settled. */
      readonly after?: () => Promise<unknown>;
      /** The user scrolled away: the last turn must stay out of sight. */
      readonly away?: boolean;
      /** The sentence arrived at, when not the last. */
      readonly segmentId?: number;
      /** Once measured. */
      readonly reset?: () => Promise<unknown>;
    }[] = [
      { name: "cited", route: `/episode/${episodeId}?t=${lastTurnMs}` },
      {
        name: "followed",
        route: `/episode/${episodeId}`,
        // As the player's follow brings the turn playing to the middle.
        after: () =>
          page.eval(
            `[...document.querySelectorAll("[data-segment-id]")].at(-1).scrollIntoView({ block: "center" })`,
          ),
      },
      { name: "cited-late-layout", route: `/episode/${episodeId}?t=${lastTurnMs}`, early: late },
      // Already in view on arrival, low on the screen, then the screen made
      // shorter from the bottom over it, as the player coming up does: held
      // all the same.
      {
        name: "cited-in-view-shorter",
        route: `/episode/${episodeId}?t=${startOf(low)}`,
        early: () =>
          page.eval(`(async () => {
            await new Promise((done) => setTimeout(done, 100));
            const main = document.getElementById("main");
            const row = document.querySelector('[data-segment-id="${low}"]');
            // Its last 30 px under the screen's new bottom.
            const height = Math.round(row.getBoundingClientRect().bottom - main.getBoundingClientRect().top - 30);
            main.style.flex = "none";
            main.style.height = height + "px";
          })()`),
        reset: () =>
          page.eval(`(() => {
            const main = document.getElementById("main");
            main.style.flex = "";
            main.style.height = "";
          })()`),
        segmentId: low,
      },
      {
        name: "cited-user-scrolled",
        route: `/episode/${episodeId}?t=${lastTurnMs}`,
        early: async () => {
          await page.wheel(center.x, center.y, -1_500);
          await late();
        },
        away: true,
      },
    ];
    for (const way of ways) {
      await page.go("/");
      await sleep(500);
      await page.go(way.route);
      await page.waitFor(`document.querySelectorAll("[data-segment-id]").length > 0`, 30_000);
      await way.early?.();
      await sleep(1_500);
      await way.after?.();
      await sleep(800);
      const seen = await page.eval<Measure>(measure(way.segmentId));
      console.log(way.name, JSON.stringify(seen));
      if (values.out !== undefined)
        writeFileSync(join(values.out, `long-scroll-${way.name}.png`), await page.screenshot());
      await way.reset?.();
      if (seen.above.length > 0) failures.push(`${way.name}: scrolled above main: ${seen.above}`);
      if (!seen.scrollable) failures.push(`${way.name}: main has nothing to scroll`);
      if (!seen.mainInCard) failures.push(`${way.name}: main moved out of its card`);
      if (way.away === true) {
        if (seen.turnInView) failures.push(`${way.name}: brought back where the user left`);
        continue;
      }
      if (!seen.turnInView) failures.push(`${way.name}: the turn arrived at is out of sight`);
      if (way.segmentId !== undefined) continue;
      if (seen.gap > MAX_GAP_PX) failures.push(`${way.name}: ${seen.gap} px blank under the end`);
    }
  } finally {
    await stop();
  }
} finally {
  rmSync(data, { recursive: true, force: true, maxRetries: 5 });
}
if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
} else console.log("the end of a long transcript stays above the player");
