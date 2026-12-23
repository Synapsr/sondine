import { DAY_MS, type ZoneOutcome } from "@sondine/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { upsertApp, upsertTrackRun } from "./capture-import";
import { recordCallActive } from "./calls";
import { muteCallApp, mutedCallApps } from "./call-offers";
import { dictationApps, setDictationApp } from "./dictation-apps";
import { helperAppBase, mergeHelperApps } from "./helper-apps";
import {
  liveTextToRemove,
  recordingsToDelete,
  recordingsToSilence,
  episodePrivacy,
} from "./privacy-policy";
import { addZone, listZones, updateZone } from "./privacy-zones";
import { count, seedEpisode, startRun, t0, tempDatabase, type TempDatabase } from "./test-helpers";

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
