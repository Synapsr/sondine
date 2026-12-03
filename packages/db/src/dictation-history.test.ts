import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { upsertApp } from "./capture-import";
import { dictationEpisodeText, dictationHistory, dictationHistoryApps } from "./dictation-history";
import { publishAnalysis } from "./publish";
import {
  at,
  seedEpisode,
  seedTrackRun,
  segment,
  startRun,
  t0,
  tempDatabase,
  turn,
  type TempDatabase,
} from "./test-helpers";

// The dictations' history (ADR 056): every dictation kept, newest first
// across days, the app that dictated it, the app it was said to, its whole
// text and whether it can still be heard.

let temp: TempDatabase;
beforeEach(() => {
  temp = tempDatabase();
});
afterEach(() => temp.cleanup());

const app = (bundleId: string, name: string) =>
  upsertApp(temp.db, { bundleId, name, seenAtMs: t0 }).appId;

/** A dictation over [start, end] seconds, dictated by `by`, said to `to` when given. */
function dictation(
  trackRunId: number,
  start: number,
  end: number,
  by: number,
  lines: readonly string[],
  to?: number,
) {
  const { episodeId, regionIds } = seedEpisode(temp.db, [[start, end]], trackRunId);
  temp.db.client
    .prepare(
      "UPDATE episodes SET context = 'dictation', size = 'moment', primary_app_id = ? WHERE id = ?",
    )
    .run(by, episodeId);
  const step = (end - start) / lines.length;
  const runId = startRun(temp.db, episodeId, "asr");
  publishAnalysis(temp.db, {
    episodeId,
    stage: "asr",
    runId,
    inputGeneration: 1,
    segments: lines.map((text, i) =>
      segment(trackRunId, start + i * step, start + (i + 1) * step - 0.1, text),
    ),
    turns: [turn(trackRunId, start, end, "S1")],
  });
  const regionId = regionIds[0];
  if (to !== undefined && regionId !== undefined) {
    temp.db.client
      .prepare(
        `INSERT INTO foreground_spans (speech_region_id, track_run_id, sample_start, sample_end,
           wall_start_ms, wall_end_ms, app_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(regionId, trackRunId, at(start), at(end), t0 + start * 1000, t0 + end * 1000, to);
  }
  return episodeId;
}

describe("the dictations' history", () => {
  it("lists every dictation newest first, with its whole text and where it went", () => {
    const run = seedTrackRun(temp.db);
    const sondine = app("app.sondine", "Sondine");
    const hex = app("anomaly.hex", "Hex");
    const notes = app("com.apple.Notes", "Notes");
    const first = dictation(run, 10, 20, hex, ["Penser au pain.", "Et au lait."], notes);
    const second = dictation(run, 100, 110, sondine, ["Bonjour Camille."]);
    // A conversation is never in it.
    seedEpisode(temp.db, [[200, 230]], run);
    const page = dictationHistory(temp.db, { limit: 10 });
    expect(page.more).toBe(false);
    expect(page.items.map((item) => item.episodeId)).toEqual([second, first]);
    expect(page.items[1]).toMatchObject({
      dictatedBy: { bundleId: "anomaly.hex", name: "Hex" },
      saidTo: { bundleId: "com.apple.Notes", name: "Notes" },
      text: "Penser au pain. Et au lait.",
      audioGone: false,
    });
    expect(page.items[0]?.saidTo).toBeNull();
    expect(dictationEpisodeText(temp.db, first)).toBe("Penser au pain. Et au lait.");
    expect(dictationHistoryApps(temp.db).map((entry) => entry.name)).toEqual(["Hex", "Sondine"]);
  });

  it("pages, filters by the app that dictated, and finds words", () => {
    const run = seedTrackRun(temp.db);
    const sondine = app("app.sondine", "Sondine");
    const hex = app("anomaly.hex", "Hex");
    const a = dictation(run, 10, 20, hex, ["Le devis de 50 % pour Lumy."]);
    const b = dictation(run, 100, 110, sondine, ["Rappeler le plombier."]);
    const c = dictation(run, 200, 210, sondine, ["Commander le pain."]);
    const firstPage = dictationHistory(temp.db, { limit: 2 });
    expect(firstPage.items.map((item) => item.episodeId)).toEqual([c, b]);
    expect(firstPage.more).toBe(true);
    const last = firstPage.items.at(-1);
    if (last === undefined) throw new Error("a page");
    const next = dictationHistory(temp.db, {
      limit: 2,
      before: { startedAtMs: last.startedAtMs, episodeId: last.episodeId },
    });
    expect(next.items.map((item) => item.episodeId)).toEqual([a]);
    expect(
      dictationHistory(temp.db, { limit: 10, dictatedBy: "anomaly.hex" }).items.map(
        (item) => item.episodeId,
      ),
    ).toEqual([a]);
    expect(
      dictationHistory(temp.db, { limit: 10, query: "PLOMBIER" }).items.map(
        (item) => item.episodeId,
      ),
    ).toEqual([b]);
    // « % » is a character, not a wildcard.
    expect(dictationHistory(temp.db, { limit: 10, query: "50 %" }).items).toHaveLength(1);
    expect(dictationHistory(temp.db, { limit: 10, query: "%" }).items).toHaveLength(1);
  });

  it("says when a dictation's audio is gone", () => {
    const run = seedTrackRun(temp.db);
    const id = dictation(run, 10, 20, app("app.sondine", "Sondine"), ["Bonjour."]);
    temp.db.client.prepare("UPDATE episodes SET audio_gone_at_ms = ? WHERE id = ?").run(t0, id);
    expect(dictationHistory(temp.db, { limit: 10 }).items[0]?.audioGone).toBe(true);
  });
});
