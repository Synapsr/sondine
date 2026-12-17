import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { upsertApp } from "./capture-import";
import { deleteEpisode } from "./delete-episode";
import { deletePassage } from "./delete-passage";
import {
  dictationEpisodeText,
  dictationHistory,
  dictationHistoryApps,
  touchesDictations,
} from "./dictation-history";
import { forgetRange } from "./forget-range";
import { markSondineDictation } from "./sondine-dictation-marks";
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
    expect(page.next).toBeNull();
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
    if (firstPage.next === null) throw new Error("a next page");
    expect(firstPage.next.episodeId).toBe(b);
    const next = dictationHistory(temp.db, { limit: 2, before: firstPage.next });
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
    // Nothing searchable is no match, never every dictation.
    expect(dictationHistory(temp.db, { limit: 10, query: "%" }).items).toEqual([]);
  });

  it("finds words as Search does: accents and capitals ignored", () => {
    const run = seedTrackRun(temp.db);
    const by = app("app.sondine", "Sondine");
    const id = dictation(run, 10, 20, by, ["École fermée jeudi, prévenir Élodie."]);
    dictation(run, 100, 110, by, ["Rien à voir."]);
    for (const query of ["école", "ecole", "ÉCOLE", "elodie", "Élo"]) {
      expect(
        dictationHistory(temp.db, { limit: 10, query }).items.map((item) => item.episodeId),
        query,
      ).toEqual([id]);
    }
  });

  it("reads a deep page by a bounded seek on the dictations' index", () => {
    const plan = temp.db.client
      .prepare(
        `EXPLAIN QUERY PLAN SELECT e.id FROM episodes e
         WHERE e.context = 'dictation' AND (e.started_at_ms, e.id) < (?, ?)
         ORDER BY e.started_at_ms DESC, e.id DESC LIMIT 41`,
      )
      .all(t0, 1)
      .map((row) => String((row as { detail: unknown }).detail))
      .join("\n");
    expect(plan).toContain("episodes_dictation_idx");
    expect(plan).toMatch(
      /SEARCH e USING (COVERING )?INDEX episodes_dictation_idx \(started_at_ms</,
    );
  });

  it("tells whether the episodes touched hold a dictation, by their keys only", () => {
    const run = seedTrackRun(temp.db);
    const hex = app("anomaly.hex", "Hex");
    const dictated = dictation(run, 10, 20, hex, ["Bonjour."]);
    const { episodeId: talk } = seedEpisode(temp.db, [[100, 130]], run);
    expect(touchesDictations(temp.db, [talk])).toBe(false);
    expect(touchesDictations(temp.db, [talk, dictated])).toBe(true);
    expect(touchesDictations(temp.db, [])).toBe(false);
    const plan = temp.db.client
      .prepare(
        `EXPLAIN QUERY PLAN SELECT 1 FROM episodes
         WHERE id IN (SELECT value FROM json_each(?)) AND context = 'dictation' LIMIT 1`,
      )
      .all("[1]")
      .map((row) => String((row as { detail: unknown }).detail))
      .join("\n");
    expect(plan).toMatch(/SEARCH episodes USING INTEGER PRIMARY KEY/);
    expect(plan).not.toMatch(/SCAN episodes/);
  });

  it("gives no text of a dictation deleted, by itself, by a passage or by a range", () => {
    const run = seedTrackRun(temp.db);
    const by = app("app.sondine", "Sondine");
    const whole = dictation(run, 10, 20, by, ["Premier."]);
    const passage = dictation(run, 100, 110, by, ["Deuxième."]);
    const ranged = dictation(run, 200, 210, by, ["Troisième."]);
    deleteEpisode(temp.db, whole, { origin: "app", nowMs: t0 + 400_000 });
    deletePassage(temp.db, {
      episodeId: passage,
      fromMs: t0 + 100_000,
      toMs: t0 + 110_000,
      origin: "app",
      nowMs: t0 + 400_000,
    });
    forgetRange(temp.db, {
      fromWallMs: t0 + 195_000,
      toWallMs: t0 + 215_000,
      origin: "app",
      nowMs: t0 + 400_000,
    });
    for (const id of [whole, passage, ranged]) expect(dictationEpisodeText(temp.db, id)).toBeNull();
    expect(dictationHistory(temp.db, { limit: 10 }).items).toEqual([]);
  });

  it("says when a dictation's audio is gone", () => {
    const run = seedTrackRun(temp.db);
    const id = dictation(run, 10, 20, app("app.sondine", "Sondine"), ["Bonjour."]);
    temp.db.client.prepare("UPDATE episodes SET audio_gone_at_ms = ? WHERE id = ?").run(t0, id);
    expect(dictationHistory(temp.db, { limit: 10 }).items[0]?.audioGone).toBe(true);
  });
});

/** The helper's listen of one of Sondine's dictations, over [start, end] seconds. */
function listen(uid: string, start: number, end: number) {
  temp.db.client
    .prepare(
      `INSERT INTO listens (uid, session_id, bundle_id, app_id, via, started_wall_ms,
         started_continuous_us, ended_wall_ms, ended_continuous_us, end_reason, last_seen_wall_ms,
         last_seen_continuous_us, updated_at_ms)
       VALUES (?, 'session', 'app.sondine', (SELECT id FROM apps WHERE bundle_id = 'app.sondine'),
         'app', ?, ?, ?, ?, 'ended', ?, ?, ?)`,
    )
    .run(
      uid,
      t0 + start * 1000,
      start * 1e6,
      t0 + end * 1000,
      end * 1e6,
      t0 + end * 1000,
      end * 1e6,
      t0,
    );
}

describe("one row per dictation (2026-12-10)", () => {
  it("splits an episode holding several of Sondine's dictations, each with its text and mark", () => {
    const run = seedTrackRun(temp.db);
    const sondine = app("app.sondine", "Sondine");
    app("com.apple.Notes", "Notes");
    // Three dictations said 4 and 9 s apart, grouped into one episode.
    const episode = dictation(run, 10, 40, sondine, ["Acheter du pain.", "Appeler Léa.", "Rien."]);
    listen("d1", 10, 19);
    listen("d2", 20, 29);
    listen("d3", 30, 39);
    markSondineDictation(
      temp.db,
      {
        uid: "d2",
        startedWallMs: t0 + 20_000,
        endedWallMs: t0 + 29_000,
        cancelled: false,
        paused: false,
        appBundleId: "com.apple.Notes",
      },
      t0,
    );
    markSondineDictation(
      temp.db,
      {
        uid: "d3",
        startedWallMs: t0 + 30_000,
        endedWallMs: t0 + 39_000,
        cancelled: true,
        paused: false,
        appBundleId: null,
      },
      t0,
    );
    const page = dictationHistory(temp.db, { limit: 10 });
    expect(page.items.map((item) => [item.episodeId, item.text, item.cancelled])).toEqual([
      [episode, "Rien.", true],
      [episode, "Appeler Léa.", false],
      [episode, "Acheter du pain.", false],
    ]);
    expect(page.items[1]).toMatchObject({
      startedAtMs: t0 + 20_000,
      endedAtMs: t0 + 29_000,
      part: { fromMs: t0 + 20_000, toMs: t0 + 29_000 },
      saidTo: { bundleId: "com.apple.Notes", name: "Notes" },
    });
    // « Copier » gives that row's text alone, the episode's whole without a part.
    expect(dictationEpisodeText(temp.db, episode, { fromMs: t0 + 20_000, toMs: t0 + 29_000 })).toBe(
      "Appeler Léa.",
    );
    expect(dictationEpisodeText(temp.db, episode)).toBe("Acheter du pain. Appeler Léa. Rien.");
    // A search shows the rows it finds, not their neighbours.
    expect(
      dictationHistory(temp.db, { limit: 10, query: "léa" }).items.map((item) => item.text),
    ).toEqual(["Appeler Léa."]);
    // A page never cuts an episode.
    const later = dictation(run, 100, 110, sondine, ["Après."]);
    const first = dictationHistory(temp.db, { limit: 2 });
    expect(first.items.map((item) => item.episodeId)).toEqual([later]);
    expect(first.next?.episodeId).toBe(later);
    if (first.next === null) throw new Error("a next page");
    // The next page: two of the three, then the last one.
    const second = dictationHistory(temp.db, { limit: 2, before: first.next });
    expect(second.items.map((item) => item.text)).toEqual(["Rien.", "Appeler Léa."]);
    expect(second.next).toEqual({ startedAtMs: t0 + 10_000, episodeId: episode, skip: 2 });
    if (second.next === null) throw new Error("a last page");
    expect(
      dictationHistory(temp.db, { limit: 2, before: second.next }).items.map((item) => item.text),
    ).toEqual(["Acheter du pain."]);
  });

  it("keeps one row for an episode with one dictation, marked when it was cancelled", () => {
    const run = seedTrackRun(temp.db);
    const sondine = app("app.sondine", "Sondine");
    const episode = dictation(run, 10, 20, sondine, ["Annulé en route."]);
    listen("only", 10, 19);
    markSondineDictation(
      temp.db,
      {
        uid: "only",
        startedWallMs: t0 + 10_000,
        endedWallMs: t0 + 19_000,
        cancelled: true,
        paused: false,
        appBundleId: null,
      },
      t0,
    );
    expect(dictationHistory(temp.db, { limit: 10 }).items).toEqual([
      expect.objectContaining({ episodeId: episode, part: null, cancelled: true }),
    ]);
  });

  it("shows what was pasted when a cleanup changed what was said, the transcript kept (ADR 064)", () => {
    const run = seedTrackRun(temp.db);
    const sondine = app("app.sondine", "Sondine");
    dictation(run, 10, 20, sondine, ["Euh, on se voit mardi, non, mercredi."]);
    listen("cleaned", 10, 19);
    const mark = {
      uid: "cleaned",
      startedWallMs: t0 + 10_000,
      endedWallMs: t0 + 19_000,
      cancelled: false,
      paused: false,
      appBundleId: "com.apple.mail",
    };
    markSondineDictation(temp.db, { ...mark, pastedText: "On se voit mercredi." }, t0);
    // The same dictation marked again (nothing pasted said): what was pasted stays.
    markSondineDictation(temp.db, mark, t0 + 1);
    expect(dictationHistory(temp.db, { limit: 10 }).items).toEqual([
      expect.objectContaining({
        text: "Euh, on se voit mardi, non, mercredi.",
        pasted: "On se voit mercredi.",
      }),
    ]);
    // Deleted with its time, as the transcript is.
    forgetRange(temp.db, {
      fromWallMs: t0 + 9_000,
      toWallMs: t0 + 21_000,
      origin: "app",
      nowMs: t0 + 2,
    });
    expect(dictationHistory(temp.db, { limit: 10 }).items.map((item) => item.pasted)).not.toContain(
      "On se voit mercredi.",
    );
  });

  it("never splits another app's dictation, and drops a row deleted from its episode", () => {
    const run = seedTrackRun(temp.db);
    const sondine = app("app.sondine", "Sondine");
    const hex = app("anomaly.hex", "Hex");
    // Hex dictated over the time two Sondine listens span: one row, Hex's.
    const hexEpisode = dictation(run, 10, 40, hex, ["Par Hex."]);
    listen("s1", 10, 19);
    listen("s2", 20, 29);
    expect(dictationHistory(temp.db, { limit: 10 }).items).toEqual([
      expect.objectContaining({ episodeId: hexEpisode, part: null, text: "Par Hex." }),
    ]);
    // Three of Sondine's in one episode; the middle one deleted from its row.
    const episode = dictation(run, 100, 130, sondine, ["Un.", "Deux.", "Trois."]);
    listen("a", 100, 109);
    listen("b", 110, 119);
    listen("c", 120, 129);
    deletePassage(temp.db, {
      episodeId: episode,
      fromMs: t0 + 110_000,
      toMs: t0 + 119_000,
      origin: "app",
      nowMs: t0 + 400_000,
    });
    const rows = dictationHistory(temp.db, { limit: 10 }).items.filter(
      (item) => item.episodeId === episode,
    );
    expect(rows.map((item) => item.text)).toEqual(["Trois.", "Un."]);
  });

  it("pages inside an episode that holds more dictations than a page", () => {
    const run = seedTrackRun(temp.db);
    const sondine = app("app.sondine", "Sondine");
    const lines = Array.from({ length: 5 }, (_, i) => `Phrase ${i + 1}.`);
    dictation(run, 0, 50, sondine, lines);
    for (let i = 0; i < 5; i += 1) listen(`p${i}`, i * 10, i * 10 + 9);
    const seen: string[] = [];
    let before: Parameters<typeof dictationHistory>[1]["before"];
    for (let page = 0; page < 5; page += 1) {
      const result = dictationHistory(temp.db, { limit: 2, ...(before ? { before } : {}) });
      seen.push(...result.items.map((item) => item.text));
      if (result.next === null) break;
      before = result.next;
    }
    expect(seen).toEqual(["Phrase 5.", "Phrase 4.", "Phrase 3.", "Phrase 2.", "Phrase 1."]);
  });
});
