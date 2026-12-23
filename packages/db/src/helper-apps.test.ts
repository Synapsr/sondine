import { DAY_MS, type ZoneOutcome } from "@sondine/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeSpeechRegion,
  openSpeechRegion,
  recordSpoolCommit,
  recordSpoolFile,
  upsertApp,
  upsertTrackRun,
} from "./capture-import";
import { recordCallActive } from "./calls";
import { muteCallApp, mutedCallApps } from "./call-offers";
import { dictationApps, setDictationApp } from "./dictation-apps";
import { dropMergedHelperRecordings, helperAppBase, mergeHelperApps } from "./helper-apps";
import {
  liveTextToRemove,
  recordingsToDelete,
  recordingsToSilence,
  episodePrivacy,
} from "./privacy-policy";
import { addZone, keepEpisodeAudio, listZones, updateZone } from "./privacy-zones";
import {
  at,
  count,
  rate,
  seedEpisode,
  startRun,
  t0,
  tempDatabase,
  type TempDatabase,
} from "./test-helpers";

let temp: TempDatabase;
beforeEach(() => {
  temp = tempDatabase();
});
afterEach(() => temp.cleanup());

const DISCORD = "com.hnc.Discord";
const RENDERER = "com.hnc.Discord.helper.Renderer";
const SERVICE = "com.hnc.Discord.helper";

const app = (bundleId: string, name: string, seenAtMs = t0): number =>
  upsertApp(temp.db, { bundleId, name, seenAtMs }).appId;

const appIdOf = (bundleId: string): number | undefined => {
  const row = temp.db.statement("SELECT id FROM apps WHERE bundle_id = ?").get(bundleId);
  return row === undefined ? undefined : Number(row["id"]);
};

/** A Discord episode as 0.28 recorded it: its regions on the helper's app track. */
function helperEpisode(
  appId: number,
  startS: number,
  context = "media",
): ReturnType<typeof seedEpisode> {
  const episode = seedEpisode(temp.db, [[startS, startS + 10]]);
  temp.db
    .statement("UPDATE track_runs SET app_id = ?, track_key = ?, source_kind = 'app' WHERE id = ?")
    .run(appId, `app:${SERVICE}`, episode.trackRunId);
  temp.db
    .statement("UPDATE episodes SET context = ?, primary_app_id = ? WHERE id = ?")
    .run(context, appId, episode.episodeId);
  return episode;
}

function call(
  bundleId: string,
  appId: number,
  uid: string,
  fromMs: number,
  toMs: number,
  table = "calls",
): void {
  temp.db
    .statement(
      `INSERT INTO ${table} (uid, session_id, bundle_id, app_id, via, started_wall_ms, started_continuous_us,
         ended_wall_ms, ended_continuous_us, end_reason, last_seen_wall_ms, last_seen_continuous_us, updated_at_ms)
       VALUES (?, 's1', ?, ?, ?, ?, ?, ?, ?, 'ended', ?, ?, ?)`,
    )
    .run(
      uid,
      bundleId,
      appId,
      table === "calls" ? "call_app" : "app",
      fromMs,
      fromMs * 1000,
      toMs,
      toMs * 1000,
      toMs,
      toMs * 1000,
      toMs,
    );
}

describe("a helper's bundle id", () => {
  it("names its app by a Chromium helper suffix, and nothing else", () => {
    expect(helperAppBase(RENDERER)).toBe(DISCORD);
    expect(helperAppBase(SERVICE)).toBe(DISCORD);
    expect(helperAppBase("com.google.chrome.for.testing.helper.renderer")).toBe(
      "com.google.chrome.for.testing",
    );
    expect(helperAppBase("com.anysphere.sand.electron-helper")).toBeNull();
    expect(helperAppBase(DISCORD)).toBeNull();
    expect(helperAppBase("helper.helper")).toBeNull();
  });
});

describe("merging apps named after their helper", () => {
  it("moves everything that cites a helper to its app, once, without losing a row", () => {
    const discord = app(DISCORD, "Discord", t0 - 30 * DAY_MS);
    const renderer = app(RENDERER, "Discord Helper (Renderer)", t0);
    const service = app(SERVICE, "Discord Helper", t0 + DAY_MS);
    const testing = app("com.google.chrome.for.testing.helper", "Google Chrome for Testing Helper");
    app("com.example.mirage.helper", "Mirage");
    app("com.example.sand.electron-helper", "Sand Helper");

    const media = helperEpisode(service, 10);
    temp.db
      .statement("UPDATE speech_regions SET attributed_app_id = ? WHERE id = ?")
      .run(renderer, media.regionIds[0] ?? 0);
    const callEpisode = helperEpisode(renderer, 100, "call");
    call(RENDERER, renderer, "c1", t0 + 100_000, t0 + 110_000);
    call(RENDERER, renderer, "l1", t0 + 95_000, t0 + 100_000, "listens");
    temp.db
      .statement(
        `INSERT INTO identity_rules (scope, app_id, recognize, created_at_ms, updated_at_ms)
         VALUES ('app', ?, 0, ?, ?)`,
      )
      .run(renderer, t0, t0);
    const zone = addZone(
      temp.db,
      { kind: "app", bundleId: RENDERER, name: "Discord Helper (Renderer)" },
      t0,
    );
    muteCallApp(temp.db, { bundleId: RENDERER, name: "Discord Helper (Renderer)" }, t0);
    muteCallApp(temp.db, { bundleId: DISCORD, name: "Discord" }, t0);
    setDictationApp(temp.db, SERVICE, false, t0);
    const before = Object.fromEntries(
      [
        "episodes",
        "episode_regions",
        "speech_regions",
        "track_runs",
        "calls",
        "listens",
        "privacy_zone_spans",
      ].map((table) => [table, count(temp.db, table)]),
    );

    const report = mergeHelperApps(temp.db, t0 + 2 * DAY_MS);
    expect(report?.merged).toEqual([
      { from: RENDERER, to: DISCORD },
      { from: SERVICE, to: DISCORD },
      { from: "com.google.chrome.for.testing.helper", to: "com.google.chrome.for.testing" },
    ]);
    // Not a helper's name, or no helper's id: a doubt stays as it was.
    expect(report?.kept).toEqual(["com.example.mirage.helper"]);
    expect(appIdOf("com.example.sand.electron-helper")).toBeDefined();

    // Nothing is lost; every row names Discord.
    for (const [table, rows] of Object.entries(before))
      expect([table, count(temp.db, table)]).toEqual([table, rows]);
    expect(appIdOf(RENDERER)).toBeUndefined();
    expect(appIdOf(SERVICE)).toBeUndefined();
    expect(
      temp.db
        .statement("SELECT name, first_seen_ms, last_seen_ms FROM apps WHERE id = ?")
        .get(discord),
    ).toEqual({
      name: "Discord",
      first_seen_ms: t0 - 30 * DAY_MS,
      last_seen_ms: t0 + DAY_MS,
    });
    const testingApp = temp.db
      .statement("SELECT name FROM apps WHERE bundle_id = 'com.google.chrome.for.testing'")
      .get();
    expect(testingApp).toEqual({ name: "Google Chrome for Testing" });
    expect(appIdOf("com.google.chrome.for.testing.helper")).toBeUndefined();
    expect(testing).toBeGreaterThan(0);
    expect(count(temp.db, "episodes", `primary_app_id = ${discord}`)).toBe(2);
    expect(count(temp.db, "track_runs", `app_id = ${discord}`)).toBe(2);
    // The helper's own key stays: it is the run's, as the helper reported it.
    expect(count(temp.db, "track_runs", `track_key = 'app:${SERVICE}'`)).toBe(2);
    expect(count(temp.db, "speech_regions", `attributed_app_id = ${discord}`)).toBe(1);
    expect(count(temp.db, "calls", `bundle_id = '${DISCORD}' AND app_id = ${discord}`)).toBe(1);
    expect(count(temp.db, "listens", `bundle_id = '${DISCORD}' AND app_id = ${discord}`)).toBe(1);
    expect(
      count(temp.db, "identity_rules", `scope = 'app' AND app_id = ${discord} AND recognize = 0`),
    ).toBe(1);
    expect(callEpisode.episodeId).toBeGreaterThan(media.episodeId);

    // Settings that cited the helper cite Discord; the zone keeps its id, state and spans.
    const moved = listZones(temp.db).find((candidate) => candidate.id === zone.id);
    expect(moved?.situation).toEqual({ kind: "app", bundleId: DISCORD, name: "Discord" });
    expect(moved?.outcome).toBe("nothing");
    expect(
      temp.db
        .statement(
          "SELECT situation, started_wall_ms, ended_wall_ms FROM privacy_zone_spans WHERE zone_id = ?",
        )
        .all(zone.id),
    ).toEqual([
      {
        situation: JSON.stringify({ kind: "app", bundleId: DISCORD, name: "Discord" }),
        started_wall_ms: t0,
        ended_wall_ms: null,
      },
    ]);
    expect(mutedCallApps(temp.db)).toEqual([{ bundleId: DISCORD, name: "Discord" }]);
    expect(dictationApps(temp.db).has(DISCORD)).toBe(false);
    expect(dictationApps(temp.db).has(SERVICE)).toBe(false);

    // Once; the helper's id names Discord from then on, its name never.
    expect(app(RENDERER, "Discord Helper (Renderer)", t0 + 3 * DAY_MS)).toBe(discord);
    expect(mergeHelperApps(temp.db, t0 + 3 * DAY_MS)).toBeNull();
    expect(appIdOf(RENDERER)).toBeUndefined();
    expect(temp.db.statement("SELECT name FROM apps WHERE id = ?").get(discord)).toEqual({
      name: "Discord",
    });
  });

  it("never brings a helper's row back from what the old helper left behind", () => {
    const discord = app(DISCORD, "Discord");
    app(RENDERER, "Discord Helper (Renderer)");
    const service = app(SERVICE, "Discord Helper");
    const left = helperEpisode(service, 10);
    const uid = String(
      temp.db.statement("SELECT uid FROM track_runs WHERE id = ?").get(left.trackRunId)?.["uid"],
    );
    mergeHelperApps(temp.db, t0 + DAY_MS);

    // The next start reads the spool: an app run's key names the helper (spool-reconciler.ts).
    const run = (runUid: string) =>
      upsertTrackRun(temp.db, {
        uid: runUid,
        trackKey: `app:${SERVICE}`,
        sourceKind: "app",
        startedWallMs: t0,
        nowMs: t0 + DAY_MS,
        app: { bundleId: SERVICE, seenAtMs: t0 + DAY_MS },
      });
    run(uid);
    const recovered = run("left-in-the-spool").trackRunId;
    // A call event the old helper never got to report.
    recordCallActive(temp.db, {
      uid: "late",
      sessionId: "s0",
      bundleId: RENDERER,
      via: "call_app",
      inputDeviceUid: null,
      at: { wallMs: t0, continuousUs: 1 },
      nowMs: t0 + DAY_MS,
    });
    expect(appIdOf(SERVICE)).toBeUndefined();
    expect(appIdOf(RENDERER)).toBeUndefined();
    expect(temp.db.statement("SELECT app_id FROM track_runs WHERE id = ?").get(recovered)).toEqual({
      app_id: discord,
    });
    expect(
      temp.db.statement("SELECT bundle_id, app_id FROM calls WHERE uid = 'late'").get(),
    ).toEqual({ bundle_id: DISCORD, app_id: discord });
    // A later start merges nothing again, and costs one settings read.
    expect(mergeHelperApps(temp.db, t0 + 2 * DAY_MS)).toBeNull();
  });

  it("keeps the latest voices rule when the app's and the helper's differ, and says so", () => {
    const discord = app(DISCORD, "Discord");
    const renderer = app(RENDERER, "Discord Helper (Renderer)");
    const insert = temp.db.statement(
      `INSERT INTO identity_rules (scope, app_id, recognize, created_at_ms, updated_at_ms) VALUES ('app', ?, ?, ?, ?)`,
    );
    insert.run(discord, 1, t0, t0);
    insert.run(renderer, 0, t0 + 10, t0 + 10);
    const report = mergeHelperApps(temp.db, t0 + 20);
    expect(report?.conflicts).toEqual([`identity_rules:${DISCORD}`]);
    // The latest choice stays: made on the helper's name, about Discord's calls.
    expect(temp.db.statement("SELECT app_id, recognize FROM identity_rules").all()).toEqual([
      { app_id: discord, recognize: 0 },
    ]);
  });

  it("leaves one zone when the app already had the same one", () => {
    app(DISCORD, "Discord");
    app(RENDERER, "Discord Helper (Renderer)");
    const own = addZone(temp.db, { kind: "app", bundleId: DISCORD, name: "Discord" }, t0);
    const helper = addZone(
      temp.db,
      { kind: "app", bundleId: RENDERER, name: "Discord Helper (Renderer)" },
      t0 + 10,
    );
    const other = addZone(
      temp.db,
      { kind: "app", bundleId: SERVICE, name: "Discord Helper" },
      t0 + 20,
    );
    app(SERVICE, "Discord Helper");
    updateZone(temp.db, other.id, { outcome: "text_only" }, t0 + 30);
    mergeHelperApps(temp.db, t0 + 40);
    const zones = listZones(temp.db).filter((zone) => zone.situation.kind === "app");
    // The same « Rien » twice is one; « Texte seul » stays, now on Discord too.
    expect(zones.map((zone) => [zone.id, zone.outcome])).toEqual([
      [own.id, "nothing"],
      [other.id, "text_only"],
    ]);
    expect(
      zones.every((zone) => zone.situation.kind === "app" && zone.situation.bundleId === DISCORD),
    ).toBe(true);
    // The twin's span is history: it closes now, and still says Discord.
    expect(
      temp.db
        .statement("SELECT ended_wall_ms FROM privacy_zone_spans WHERE zone_id = ?")
        .get(helper.id),
    ).toEqual({ ended_wall_ms: t0 + 40 });
  });
});

/**
 * What the periodic privacy pass does once the helper's episodes are Discord's
 * (`apps/desktop/src/core/privacy/privacy.ts`): a zone on Discord reaches the
 * episodes recorded under the helper's name while it was on, and never those
 * recorded before.
 */
describe("a zone on Discord after the merge", () => {
  const ZONE_AT = t0 + 1_000_000;
  const NOW = t0 + 9 * DAY_MS;

  function seeded(outcome: ZoneOutcome) {
    app(DISCORD, "Discord");
    const service = app(SERVICE, "Discord Helper");
    // Before the zone: from t0 + 10 s to t0 + 20 s.
    const before = helperEpisode(service, 10);
    const zone = addZone(temp.db, { kind: "app", bundleId: DISCORD, name: "Discord" }, ZONE_AT);
    if (outcome !== "nothing") updateZone(temp.db, zone.id, { outcome }, ZONE_AT);
    // While it is on: 2000 s in.
    const during = helperEpisode(service, 2_000);
    for (const episode of [before, during]) {
      for (const stage of ["asr", "asr_live"] as const) {
        const runId = startRun(temp.db, episode.episodeId, stage);
        temp.db
          .statement(
            "INSERT INTO episode_analysis (episode_id, stage, run_id, input_generation, published_at_ms) VALUES (?, ?, ?, 1, ?)",
          )
          .run(episode.episodeId, stage, runId, t0);
      }
    }
    return { before: before.episodeId, during: during.episodeId };
  }

  const pass = () => ({
    delete: [...recordingsToDelete(temp.db, NOW).ids],
    silence: [...recordingsToSilence(temp.db, NOW).ids],
    liveText: liveTextToRemove(temp.db, NOW),
  });

  it.each([
    ["nothing", { delete: false, silence: true, liveText: true }],
    ["text_only", { delete: false, silence: true, liveText: false }],
    ["audio_only", { delete: false, silence: false, liveText: true }],
    ["delete_day", { delete: true, silence: false, liveText: false }],
    ["delete_week", { delete: true, silence: false, liveText: false }],
  ] as const)(
    "« %s » reaches what was recorded while it was on, never before",
    (outcome, expected) => {
      const { before, during } = seeded(outcome);
      // Under the helper's name, no zone on Discord touched them.
      expect(pass()).toEqual({ delete: [], silence: [], liveText: [] });

      mergeHelperApps(temp.db, NOW);
      const after = pass();
      expect(after).toEqual({
        delete: expected.delete ? [during] : [],
        silence: expected.silence ? [during] : [],
        liveText: expected.liveText ? [during] : [],
      });
      expect(episodePrivacy(temp.db, [before], NOW).get(before)?.zones).toEqual([]);
      // The pass takes audio or live text; it deletes only for « Effacé après ». Each episode stays otherwise.
      expect(count(temp.db, "episodes")).toBe(2);
    },
  );
});

/**
 * Téo's choice (2026-12-23): what was recorded under a helper's name while a
 * zone at « Rien » was on for its app goes, sound and text, through the path
 * that drops such a recording at its close. Only the episodes the merged rows
 * cited; never a sweep of every « Rien ».
 */
describe("erasing what was recorded despite « Rien »", () => {
  const ZONE_ON = t0 + 1_000_000;
  const ZONE_OFF = t0 + 3_000_000;
  const NOW = t0 + 2 * DAY_MS;

  /** 2 s blocks over the 30 s of the run around `startS`, where its episode is. */
  function spool(trackRunId: number, startS: number): void {
    const firstBlock = Math.max(0, startS / 2 - 5);
    const { spoolFileId } = recordSpoolFile(temp.db, {
      trackRunId,
      seq: 0,
      relPath: `spool/app/${trackRunId}/0000.pcm`,
      sampleStart: at(firstBlock * 2),
      createdWallMs: t0,
    });
    const block = 2 * rate;
    for (let index = 0; index < 15; index++) {
      recordSpoolCommit(temp.db, {
        spoolFileId,
        byteOffset: index * block * 2,
        byteLength: block * 2,
        sampleStart: (firstBlock + index) * block,
        wallMs: t0 + (firstBlock + index) * 2000,
        crc32: index,
      });
    }
  }

  /** A transcribed episode: its text is an analysis run. */
  function transcribed(episodeId: number): void {
    const runId = startRun(temp.db, episodeId, "asr");
    temp.db
      .statement(
        "INSERT INTO episode_analysis (episode_id, stage, run_id, input_generation, published_at_ms) VALUES (?, 'asr', ?, 1, ?)",
      )
      .run(episodeId, runId, t0);
  }

  /** One more closed region on another run, in an episode. */
  function addRegion(episodeId: number, trackRunId: number, startS: number): void {
    const opened = openSpeechRegion(temp.db, {
      trackRunId,
      sampleStart: at(startS),
      wallStartMs: t0 + startS * 1000,
      vadVersion: "silero-6.2",
    });
    closeSpeechRegion(temp.db, {
      trackRunId,
      sampleStart: at(startS),
      sampleEnd: at(startS + 5),
      wallEndMs: t0 + (startS + 5) * 1000,
      endReason: "silence",
    });
    temp.db
      .statement(
        "INSERT INTO episode_regions (episode_id, speech_region_id, grouping_version, slice_sample_start) VALUES (?, ?, 'g1', ?)",
      )
      .run(episodeId, opened.speechRegionId, at(startS));
  }

  function seeded() {
    app(DISCORD, "Discord");
    const service = app(SERVICE, "Discord Helper");
    const other = app("com.example.player", "Player");
    const zone = addZone(temp.db, { kind: "app", bundleId: DISCORD, name: "Discord" }, ZONE_ON);
    addZone(temp.db, { kind: "app", bundleId: "com.example.player", name: "Player" }, ZONE_ON);
    const before = helperEpisode(service, 10);
    const during = helperEpisode(service, 2_000);
    const kept = helperEpisode(service, 2_100);
    const mixed = helperEpisode(service, 2_200);
    const otherRun = seedEpisode(temp.db, [[2_300, 2_310]]);
    temp.db
      .statement("UPDATE track_runs SET app_id = ?, source_kind = 'app' WHERE id = ?")
      .run(other, otherRun.trackRunId);
    temp.db
      .statement("UPDATE episodes SET context = 'media', primary_app_id = ? WHERE id = ?")
      .run(other, otherRun.episodeId);
    addRegion(mixed.episodeId, otherRun.trackRunId, 2_205);
    updateZone(temp.db, zone.id, { on: false }, ZONE_OFF);
    const after = helperEpisode(service, 4_000);
    for (const [episode, startS] of [
      [before, 10],
      [during, 2_000],
      [kept, 2_100],
      [mixed, 2_200],
      [otherRun, 2_300],
      [after, 4_000],
    ] as const) {
      spool(episode.trackRunId, startS);
      transcribed(episode.episodeId);
    }
    keepEpisodeAudio(temp.db, kept.episodeId, NOW - 1);
    return {
      before: before.episodeId,
      during: during.episodeId,
      duringRun: during.trackRunId,
      kept: kept.episodeId,
      mixed: mixed.episodeId,
      after: after.episodeId,
      other: otherRun.episodeId,
    };
  }

  const exists = (episodeId: number) => count(temp.db, "episodes", `id = ${episodeId}`) === 1;

  it("erases, sound and text, only what the helper recorded while « Rien » was on", () => {
    const ids = seeded();
    mergeHelperApps(temp.db, NOW);
    const dropped = dropMergedHelperRecordings(temp.db, NOW);

    // While « Rien » was on, Discord alone or one of the apps heard: the current rule
    // drops a recording a zone at « Rien » touches, whatever else it heard.
    expect([...dropped.episodeIds].toSorted((a, b) => a - b)).toEqual([ids.during, ids.mixed]);
    expect(exists(ids.during) || exists(ids.mixed)).toBe(false);
    expect(count(temp.db, "analysis_runs", `episode_id IN (${ids.during}, ${ids.mixed})`)).toBe(0);
    expect(
      count(temp.db, "chunks", `track_run_id = ${ids.duringRun} AND audio_state = 'deleted'`),
    ).toBeGreaterThan(0);
    expect(dropped.chunks.length).toBeGreaterThan(0);
    // Before the zone, after it was switched off, kept by « Garder l'audio »: stays.
    expect([ids.before, ids.after, ids.kept].every(exists)).toBe(true);
    // An episode the merge never cited stays, even under a « Rien » of its own app.
    expect(exists(ids.other)).toBe(true);
  });

  it("survives a stop between the merge and the erasing, and erases once", () => {
    const ids = seeded();
    mergeHelperApps(temp.db, NOW);
    // A stop before the pass: the list is in the database.
    const db = temp.reopen();
    const first = dropMergedHelperRecordings(db, NOW + 1);
    expect([...first.episodeIds].toSorted((a, b) => a - b)).toEqual([ids.during, ids.mixed]);
    expect(dropMergedHelperRecordings(db, NOW + 2)).toEqual({ episodeIds: [], chunks: [] });
    expect(
      [ids.before, ids.after, ids.kept, ids.other].every(
        (id) => count(db, "episodes", `id = ${id}`) === 1,
      ),
    ).toBe(true);
  });

  /** What the user puts into an episode, on its run at `sample`. */
  const ADDED: readonly (readonly [string, (run: number, sample: number) => void])[] = [
    [
      "a note",
      (run, sample) =>
        temp.db
          .statement(
            `INSERT INTO context_items (kind, track_run_id, anchor_sample, body, origin, created_at_ms, updated_at_ms)
             VALUES ('note', ?, ?, 'x', 'app', ?, ?)`,
          )
          .run(run, sample, t0, t0),
    ],
    [
      "an annotation",
      (run, sample) => {
        const item = temp.db
          .statement(
            `INSERT INTO context_items (kind, track_run_id, anchor_sample, origin, created_at_ms, updated_at_ms)
             VALUES ('annotation', ?, ?, 'app', ?, ?) RETURNING id`,
          )
          .get(run, sample, t0, t0);
        temp.db
          .statement(
            "INSERT INTO context_annotations (item_id, start_us, end_us, manifest, record) VALUES (?, 0, 1, '{}', '{}')",
          )
          .run(Number(item?.["id"]));
      },
    ],
    [
      "a tag",
      (run, sample) => {
        const tag = temp.db
          .statement(
            "INSERT INTO tags (name, key, created_at_ms, used_at_ms) VALUES ('t', 't', ?, ?) RETURNING id",
          )
          .get(t0, t0);
        temp.db
          .statement(
            "INSERT INTO recording_tags (tag_id, track_run_id, anchor_sample, origin, created_at_ms) VALUES (?, ?, ?, 'app', ?)",
          )
          .run(Number(tag?.["id"]), run, sample, t0);
      },
    ],
    [
      "a sentence corrected by hand",
      (run, sample) =>
        temp.db
          .statement(
            `INSERT INTO user_assertions (kind, track_run_id, sample_start, sample_end, payload, origin, created_at_ms)
             VALUES ('transcript_edit', ?, ?, ?, '{}', 'app', ?)`,
          )
          .run(run, sample, sample + rate, t0),
    ],
    [
      "their word on a commitment",
      (run, sample) => {
        const mark = temp.db
          .statement(
            `INSERT INTO journal_marks (kind, status, generated_text, source_start_ms, source_end_ms, created_at_ms, updated_at_ms)
             VALUES ('commitment', 'done', 'x', ?, ?, ?, ?) RETURNING id`,
          )
          .get(t0, t0, t0, t0);
        temp.db
          .statement(
            "INSERT INTO journal_mark_spans (mark_id, track_run_id, sample_start, sample_end, wall_start_ms, wall_end_ms) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .run(Number(mark?.["id"]), run, sample, sample + rate, t0, t0);
      },
    ],
    [
      "a « Fait ? » declined",
      (run, sample) => {
        const decline = temp.db
          .statement("INSERT INTO journal_done_declines (created_at_ms) VALUES (?) RETURNING id")
          .get(t0);
        temp.db
          .statement(
            `INSERT INTO journal_done_decline_spans (decline_id, side, track_run_id, sample_start, sample_end, wall_start_ms, wall_end_ms)
             VALUES (?, 'done', ?, ?, ?, ?, ?)`,
          )
          .run(Number(decline?.["id"]), run, sample, sample + rate, t0, t0);
      },
    ],
  ];

  it.each(ADDED)("keeps an episode the user added %s to, for « Rien »'s audio rule", (_, add) => {
    const ids = seeded();
    add(ids.duringRun, at(2_005));
    mergeHelperApps(temp.db, NOW);
    const dropped = dropMergedHelperRecordings(temp.db, NOW);
    expect(dropped.episodeIds).toEqual([ids.mixed]);
    expect(exists(ids.during)).toBe(true);
    // « Rien » still takes its audio, as for any recording it could not hold back.
    expect(recordingsToSilence(temp.db, NOW).ids).toContain(ids.during);
  });

  it("does not count what Sondine wrote alone: a commitment it proposed", () => {
    const ids = seeded();
    const asr = startRun(temp.db, ids.during, "asr", 2);
    const run = temp.db
      .statement(
        `INSERT INTO journal_runs (episode_id, asr_run_id, input_hash, config_key, engine_id, status, started_at_ms)
         VALUES (?, ?, 'h', 'c', 'e', 'published', ?) RETURNING id`,
      )
      .get(ids.during, asr, t0);
    temp.db
      .statement(
        "INSERT INTO journal_items (run_id, episode_id, kind, seq, text, start_ms) VALUES (?, ?, 'commitment', 0, 'x', ?)",
      )
      .run(Number(run?.["id"]), ids.during, t0);
    mergeHelperApps(temp.db, NOW);
    expect(dropMergedHelperRecordings(temp.db, NOW).episodeIds).toContain(ids.during);
    expect(exists(ids.during)).toBe(false);
  });

  it("erases nothing without a merge", () => {
    seeded();
    expect(dropMergedHelperRecordings(temp.db, NOW)).toEqual({ episodeIds: [], chunks: [] });
    expect(count(temp.db, "episodes")).toBe(6);
  });
});
