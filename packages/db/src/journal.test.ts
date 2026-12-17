import { existsSync, readFileSync } from "node:fs";
import { journalTextSimilarity } from "@sondine/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deleteEpisode } from "./delete-episode";
import { deletePassage } from "./delete-passage";
import {
  JOURNAL_MAX_FAILURES,
  finishJournalRun,
  journalBriefCounts,
  journalBriefTargets,
  commitmentDoneSide,
  declineJournalDone,
  doneFingerprint,
  doneLineSide,
  journalDoneChecks,
  journalDoneDeclined,
  journalPersonKey,
  journalPending,
  loadJournalDone,
  loadJournalItems,
  nextJournalBrief,
  nextJournalEpisode,
  nextJournalFallback,
  publishJournalRun,
  recoverJournalRuns,
  saveJournalBriefs,
  saveJournalDoneChecks,
  setJournalMark,
  startJournalRun,
  type JournalItemInput,
  type StoredJournalItem,
} from "./journal";
import { loadJournalSource } from "./journal-input";
import {
  captureJournalDecline,
  putJournalDecline,
  removeJournalDecline,
  restoreJournalMarks,
} from "./journal-undo";
import { JOURNAL_TRIGGERS } from "./journal-triggers";
import { publishAnalysis } from "./publish";
import {
  count,
  seedEpisode,
  segment,
  startRun,
  t0,
  tempDatabase,
  turn,
  type TempDatabase,
} from "./test-helpers";
import { editSegment } from "./transcript-edits";
import { nameSpeaker } from "./people";
import { setPersonProfile } from "./person-profiles";
import { storeVoicePass } from "./voices";

const canary = "zqxjvwplonk";
const markCanary = "vbnqzrtkwyx";
const zone = "Europe/Paris";
const key = "engine@1|model@1|journal-prompt/1";
const day = { fromMs: t0 - 3_600_000, toMs: t0 + 3_600_000 };
const s = (seconds: number) => t0 + seconds * 1000;

let temp: TempDatabase;
beforeEach(() => {
  temp = tempDatabase();
});
afterEach(() => temp.cleanup());

function fileContains(path: string, needle: string): boolean {
  return existsSync(path) && readFileSync(path).includes(Buffer.from(needle));
}

/** A closed in-person conversation, 10–40 s, with a promise in its middle sentence. */
function seedConversation() {
  const { episodeId, trackRunId } = seedEpisode(temp.db, [[10, 40]]);
  temp.db.client
    .prepare("UPDATE episodes SET size = 'conversation', context = 'in_person' WHERE id = ?")
    .run(episodeId);
  const runId = startRun(temp.db, episodeId, "asr");
  expect(
    publishAnalysis(temp.db, {
      episodeId,
      stage: "asr",
      runId,
      inputGeneration: 1,
      segments: [
        segment(trackRunId, 10, 15, "on parle du budget", "A"),
        segment(trackRunId, 20, 25, `je t'envoie le devis ${canary} demain`, "B"),
        segment(trackRunId, 30, 35, "parfait merci", "A"),
      ],
      turns: [
        turn(trackRunId, 10, 15, "A"),
        turn(trackRunId, 20, 25, "B"),
        turn(trackRunId, 30, 35, "A"),
      ],
    }).published,
  ).toBe(true);
  const ids = temp.db.client
    .prepare("SELECT id FROM segments WHERE episode_id = ? ORDER BY start_ms")
    .all(episodeId)
    .map((row) => Number(row["id"]));
  return { episodeId, trackRunId, runId, segmentIds: ids };
}

/** Starts a journal pass on the episode as the queue would. */
function start(episodeId: number) {
  const source = loadJournalSource(temp.db, episodeId, zone, s(100));
  if (source === null) throw new Error("no source");
  return startJournalRun(temp.db, {
    episodeId,
    asrRunId: source.asrRunId,
    inputHash: source.inputHash,
    configKey: key,
    engineId: "engine",
    modelSha256: "sha",
    speakerRefs: { P1: "A", P2: "B" },
    nowMs: s(100),
  });
}

function items(segmentIds: readonly number[]): JournalItemInput[] {
  const [first = 0, promise = 0] = segmentIds;
  return [
    {
      kind: "event",
      text: `On a parlé du budget ${canary}`,
      whoRef: null,
      toRef: null,
      due: null,
      dueText: null,
      segmentIds: [first],
    },
    {
      kind: "commitment",
      text: "envoyer le devis",
      whoRef: "P2",
      toRef: "P1",
      due: "2026-11-03",
      dueText: "demain",
      segmentIds: [promise],
    },
  ];
}

const publish = (runId: number, list: readonly JournalItemInput[]) =>
  publishJournalRun(temp.db, { runId, items: list, metrics: {}, timeZone: zone, nowMs: s(110) });

describe("journal triggers", () => {
  it("come back at the next open when a migration rebuilt a table and dropped them", () => {
    const names = () =>
      temp.db.client
        .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'journal_%'")
        .all()
        .map((row) => String(row["name"]))
        .toSorted();
    expect(names()).toHaveLength(JOURNAL_TRIGGERS.length);
    temp.db.client.exec("DROP TRIGGER journal_segment_deleted");
    expect(names()).toHaveLength(JOURNAL_TRIGGERS.length - 1);
    const again = temp.reopen();
    expect(
      again.client
        .prepare(
          "SELECT count(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'journal_%'",
        )
        .get()?.["n"],
    ).toBe(JOURNAL_TRIGGERS.length);
  });
});

describe("the journal's queue", () => {
  it("offers a transcribed conversation until its journal is published", () => {
    const { episodeId, segmentIds } = seedConversation();
    expect(nextJournalEpisode(temp.db, key)).toEqual({ episodeId, requested: false });
    expect(journalPending(temp.db, key, day)).toEqual({ pending: 1, failed: 0 });
    expect(publish(start(episodeId), items(segmentIds))).toEqual({ published: true, items: 2 });
    expect(nextJournalEpisode(temp.db, key)).toBeNull();
    // Another prompt writes it again.
    expect(nextJournalEpisode(temp.db, "other")).toEqual({ episodeId, requested: false });
  });

  it("takes a run keyed the older way, ending with the prompt's version, as current", () => {
    const { episodeId, segmentIds } = seedConversation();
    publish(start(episodeId), items(segmentIds));
    temp.db.statement("UPDATE journal_runs SET config_key = ?").run(`qwen@1|model@1|${key}`);
    expect(nextJournalEpisode(temp.db, key)).toBeNull();
    expect(nextJournalEpisode(temp.db, `other-${key}`)).toEqual({ episodeId, requested: false });
  });

  it("writes a day again when asked, whatever wrote it, until it is written after the request", () => {
    const { episodeId, segmentIds } = seedConversation();
    publish(start(episodeId), items(segmentIds));
    expect(nextJournalEpisode(temp.db, key)).toBeNull();
    // « Réécrire ce jour » after the pass started (s(100)).
    const rewrite = { ...day, rewriteBeforeMs: s(150) };
    expect(nextJournalEpisode(temp.db, key, [rewrite])).toEqual({ episodeId, requested: true });
    expect(journalPending(temp.db, key, rewrite)).toEqual({ pending: 1, failed: 0 });
    expect(journalPending(temp.db, key, day)).toEqual({ pending: 0, failed: 0 });
    // A rewrite asked before the pass started is already done.
    expect(nextJournalEpisode(temp.db, key, [{ ...day, rewriteBeforeMs: s(50) }])).toBeNull();
  });

  it("gives up on a transcript after its failures, never counting cancelled or abandoned passes", () => {
    const { episodeId } = seedConversation();
    finishJournalRun(temp.db, start(episodeId), {
      status: "cancelled",
      errorCode: "admission",
      metrics: {},
      nowMs: s(101),
    });
    start(episodeId);
    expect(recoverJournalRuns(temp.db, s(102))).toBe(1);
    for (let i = 0; i < JOURNAL_MAX_FAILURES; i += 1) {
      expect(nextJournalEpisode(temp.db, key)).not.toBeNull();
      finishJournalRun(temp.db, start(episodeId), {
        status: "failed",
        errorCode: "not-json",
        metrics: {},
        nowMs: s(103),
      });
    }
    expect(nextJournalEpisode(temp.db, key)).toBeNull();
    expect(journalPending(temp.db, key, day)).toEqual({ pending: 0, failed: 1 });
  });

  it("gives the model the names the user gave the voices, and their words on them", () => {
    const { episodeId, runId } = seedConversation();
    for (const [label, person] of [
      ["A", { kind: "self", name: "Téo" }],
      ["B", { kind: "new", name: "Marie" }],
    ] as const) {
      nameSpeaker(temp.db, { episodeId, runId, label, person, nowMs: t0 });
    }
    const marie = Number(
      temp.db.client.prepare("SELECT id FROM people WHERE name = 'Marie'").get()?.["id"],
    );
    setPersonProfile(temp.db, { personId: marie, description: "Ma comptable", nowMs: t0 });
    const speakers = loadJournalSource(temp.db, episodeId, zone, s(100))?.input.speakers;
    expect(speakers).toContainEqual(expect.objectContaining({ label: "A", name: "Téo" }));
    expect(speakers).toContainEqual(
      expect.objectContaining({ label: "B", name: "Marie", about: "Ma comptable" }),
    );
  });

  it("takes an empty journal for a transcript without words, and asks no more", () => {
    const { episodeId, runId } = seedConversation();
    temp.db.client.prepare("UPDATE segments SET text = ' ' WHERE run_id = ?").run(runId);
    const source = loadJournalSource(temp.db, episodeId, zone, s(100));
    expect(source?.input.lines).toEqual([]);
    expect(publish(start(episodeId), [])).toEqual({ published: true, items: 0 });
    expect(nextJournalEpisode(temp.db, key)).toBeNull();
  });

  it("says which language its pass wrote each line in, when the pass said", () => {
    const { episodeId, segmentIds } = seedConversation();
    publishJournalRun(temp.db, {
      runId: start(episodeId),
      items: items(segmentIds),
      metrics: { language: "fr" },
      timeZone: zone,
      nowMs: s(110),
    });
    expect(loadJournalItems(temp.db, day).map((item) => item.language)).toEqual(["fr", "fr"]);
    publish(start(episodeId), items(segmentIds));
    expect(loadJournalItems(temp.db, day).map((item) => item.language)).toEqual([null, null]);
  });

  it("leaves out a moment under 10 s of voice, and keeps a conversation of any length", () => {
    const { episodeId, segmentIds } = seedConversation();
    const setVoiced = (size: string, voicedMs: number) =>
      temp.db.client
        .prepare("UPDATE episodes SET size = ?, voiced_ms = ? WHERE id = ?")
        .run(size, voicedMs, episodeId);
    publish(start(episodeId), items(segmentIds));
    expect(loadJournalItems(temp.db, day)).toHaveLength(2);
    // What was written before it was left out shows no more, and is not kept up.
    setVoiced("moment", 9_999);
    expect(loadJournalItems(temp.db, day)).toEqual([]);
    expect(nextJournalEpisode(temp.db, "other")).toBeNull();
    expect(journalPending(temp.db, "other", day)).toEqual({ pending: 0, failed: 0 });
    expect(loadJournalSource(temp.db, episodeId, zone, s(100))).toBeNull();
    setVoiced("moment", 10_000);
    expect(nextJournalEpisode(temp.db, "other")?.episodeId).toBe(episodeId);
    setVoiced("conversation", 5_000);
    expect(nextJournalEpisode(temp.db, "other")?.episodeId).toBe(episodeId);
    expect(loadJournalItems(temp.db, day)).toHaveLength(2);
  });

  it("puts a day the user asked for first", () => {
    const older = seedConversation();
    const { episodeId: newer } = seedEpisode(temp.db, [[2_000, 2_030]]);
    temp.db.client
      .prepare(
        "UPDATE episodes SET size = 'moment', context = 'in_person', voiced_ms = 30000 WHERE id = ?",
      )
      .run(newer);
    const run = startRun(temp.db, newer, "asr");
    const track = Number(
      temp.db.client
        .prepare("SELECT track_run_id FROM speech_regions ORDER BY id DESC LIMIT 1")
        .get()?.["track_run_id"],
    );
    publishAnalysis(temp.db, {
      episodeId: newer,
      stage: "asr",
      runId: run,
      inputGeneration: 1,
      segments: [segment(track, 2_000, 2_010, "à plus tard", "A")],
      turns: [turn(track, 2_000, 2_010, "A")],
    });
    expect(nextJournalEpisode(temp.db, key)?.episodeId).toBe(newer);
    expect(nextJournalEpisode(temp.db, key, [{ fromMs: s(0), toMs: s(100) }])).toEqual({
      episodeId: older.episodeId,
      requested: true,
    });
  });
});

describe("a journal this Mac wrote in Claude's place", () => {
  it("is offered to be written again once Claude answers, and only that one", () => {
    const { episodeId, segmentIds } = seedConversation();
    const runId = start(episodeId);
    publishJournalRun(temp.db, {
      runId,
      items: items(segmentIds),
      metrics: { writer: "claude", fallback: true },
      timeZone: zone,
      nowMs: s(110),
    });
    expect(nextJournalFallback(temp.db, key)).toEqual({ episodeId });
    // Written again by Claude: no longer a fallback.
    const again = start(episodeId);
    publishJournalRun(temp.db, {
      runId: again,
      items: items(segmentIds),
      metrics: { writer: "claude", fallback: false },
      timeZone: zone,
      nowMs: s(120),
    });
    expect(nextJournalFallback(temp.db, key)).toBeNull();
  });
});

describe("publishing a journal", () => {
  it("refuses once a sentence it read was corrected, and marks a published one stale", () => {
    const { episodeId, segmentIds, runId: asrRunId } = seedConversation();
    const runId = start(episodeId);
    const [, promise = 0] = segmentIds;
    const edit = (text: string, at: number) =>
      editSegment(temp.db, { episodeId, runId: asrRunId, segmentId: promise, text, nowMs: s(at) });
    expect(edit("je ne t'envoie rien", 105)).toBe("ok");
    expect(publish(runId, items(segmentIds))).toEqual({ published: false, reason: "stale_input" });

    const second = start(episodeId);
    expect(publish(second, items(segmentIds)).published).toBe(true);
    expect(edit("je t'envoie le devis lundi", 120)).toBe("ok");
    const shown = loadJournalItems(temp.db, day);
    expect(shown).toHaveLength(2);
    expect(shown.every((item) => item.stale)).toBe(true);
    expect(nextJournalEpisode(temp.db, key)).toEqual({ episodeId, requested: false });
  });

  it("refuses a citation outside the transcript it read", () => {
    const { episodeId, segmentIds } = seedConversation();
    const list = items(segmentIds).map((item) => ({ ...item, segmentIds: [9_999] }));
    expect(publish(start(episodeId), list)).toEqual({ published: false, reason: "bad_citation" });
  });
});

/** A unit vector along `axis`, leaning a little on `lean`. */
function unit(axis: number, lean = axis + 1, amount = 0): number[] {
  const vector = Array.from({ length: 256 }, () => 0);
  vector[axis] = Math.sqrt(1 - amount * amount);
  vector[lean] = amount;
  return vector;
}

describe("the journal's voices", () => {
  it("give an unnamed voice whom Sondine takes it for, to confirm, never as its name", () => {
    const { episodeId, runId: asrRunId, segmentIds } = seedConversation();
    expect(publish(start(episodeId), items(segmentIds)).published).toBe(true);
    // Marie, named in an earlier conversation.
    const earlier = seedEpisode(temp.db, [[200, 220]]);
    temp.db.client
      .prepare("UPDATE episodes SET context = 'in_person' WHERE id = ?")
      .run(earlier.episodeId);
    const earlierRun = startRun(temp.db, earlier.episodeId, "asr");
    publishAnalysis(temp.db, {
      episodeId: earlier.episodeId,
      stage: "asr",
      runId: earlierRun,
      inputGeneration: 1,
      segments: [segment(earlier.trackRunId, 200, 220, "bonjour", "M")],
      turns: [turn(earlier.trackRunId, 200, 220, "M")],
    });
    for (const [episode, run, voices] of [
      [earlier.episodeId, earlierRun, [{ label: "M", vector: unit(0) }]],
      [
        episodeId,
        asrRunId,
        [
          { label: "A", vector: unit(0, 1, 0.3) },
          { label: "B", vector: unit(50) },
        ],
      ],
    ] as const) {
      storeVoicePass(temp.db, {
        episodeId: episode,
        runId: run,
        embedderVersion: "v",
        voices: voices.map((voice) => ({ ...voice, speechMs: 9_000 })),
        nowMs: t0,
      });
    }
    nameSpeaker(temp.db, {
      episodeId: earlier.episodeId,
      runId: earlierRun,
      label: "M",
      person: { kind: "new", name: "Marie" },
      nowMs: t0,
    });
    const [line] = loadJournalItems(temp.db, day);
    expect(line?.voices["P1"]).toMatchObject({
      name: null,
      guess: { person: { name: "Marie" }, recognized: true },
    });
    expect(line?.voices["P2"]?.guess).toBeNull();
    // In a call, the microphone voice that speaks most is « Moi », unless it reads as Marie.
    temp.db.client.prepare("UPDATE episodes SET context = 'call' WHERE id = ?").run(episodeId);
    expect(loadJournalItems(temp.db, day)[0]?.voices["P1"]).toMatchObject({
      self: false,
      guess: { person: { name: "Marie" }, recognized: true },
    });
  });
});

describe("deleting what a journal cites", () => {
  it("a passage deleted takes every line of its conversation, from the file and the WAL", () => {
    const { episodeId, segmentIds } = seedConversation();
    const runId = start(episodeId);
    expect(publish(runId, items(segmentIds)).published).toBe(true);
    temp.db.client.exec("PRAGMA wal_checkpoint(PASSIVE)");
    expect(fileContains(temp.path, canary) || fileContains(`${temp.path}-wal`, canary)).toBe(true);
    const result = deletePassage(temp.db, {
      episodeId,
      fromMs: s(20),
      toMs: s(25),
      origin: "app",
      nowMs: s(130),
    });
    expect(result.deleted).toBe(true);
    expect(count(temp.db, "journal_items")).toBe(0);
    expect(count(temp.db, "journal_citations")).toBe(0);
    expect(count(temp.db, "journal_runs")).toBe(0);
    temp.db.client.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(fileContains(temp.path, canary)).toBe(false);
    expect(fileContains(`${temp.path}-wal`, canary)).toBe(false);
    // What is left is written again.
    expect(nextJournalEpisode(temp.db, key)?.episodeId).toBe(episodeId);
  });

  it("a pass that read a sentence deleted meanwhile cannot publish", () => {
    const { episodeId, segmentIds } = seedConversation();
    const runId = start(episodeId);
    deletePassage(temp.db, { episodeId, fromMs: s(20), toMs: s(25), origin: "app", nowMs: s(105) });
    expect(publish(runId, items(segmentIds))).toEqual({ published: false, reason: "run_missing" });
  });

  it("deleting the recording deletes its journal", () => {
    const { episodeId, segmentIds } = seedConversation();
    publish(start(episodeId), items(segmentIds));
    expect(deleteEpisode(temp.db, episodeId, { origin: "app", nowMs: s(140) }).deleted).toBe(true);
    expect(count(temp.db, "journal_items")).toBe(0);
    expect(loadJournalItems(temp.db, day)).toEqual([]);
  });
});

const briefCanary = "plmokjnhbvg";
const briefKey = "journal-brief/1";
const keys = { journal: key, brief: briefKey, sinceMs: 0 };

function written() {
  const { episodeId, segmentIds } = seedConversation();
  const runId = start(episodeId);
  expect(publish(runId, items(segmentIds)).published).toBe(true);
  const commitment = journalBriefTargets(temp.db, runId, keys)?.targets[0];
  if (commitment === undefined) throw new Error("no commitment");
  return { episodeId, segmentIds, runId, itemId: commitment.itemId };
}

describe("a name given to a voice", () => {
  it("changes neither what the journal read nor the briefs waiting on it", () => {
    const { episodeId, runId } = written();
    const before = loadJournalSource(temp.db, episodeId, zone, s(100))?.inputHash;
    expect(before).toBe(journalBriefTargets(temp.db, runId, keys)?.inputHash);
    nameSpeaker(temp.db, {
      episodeId,
      runId: Number(
        temp.db.client.prepare("SELECT asr_run_id FROM journal_runs WHERE id = ?").get(runId)?.[
          "asr_run_id"
        ],
      ),
      label: "B",
      person: { kind: "new", name: "Marie" },
      nowMs: t0,
    });
    const named = loadJournalSource(temp.db, episodeId, zone, s(100));
    expect(named?.input.speakers).toContainEqual(expect.objectContaining({ name: "Marie" }));
    // What writeBriefs compares: the same, so the brief waiting is written, not skipped.
    expect(named?.inputHash).toBe(before);
    const marie = Number(
      temp.db.client.prepare("SELECT id FROM people WHERE name = 'Marie'").get()?.["id"],
    );
    temp.db.client.prepare("UPDATE people SET name = 'Marie Dubois' WHERE id = ?").run(marie);
    expect(loadJournalSource(temp.db, episodeId, zone, s(100))?.inputHash).toBe(before);
    expect(journalBriefTargets(temp.db, runId, keys)?.targets).toHaveLength(1);
    expect(nextJournalBrief(temp.db, keys)).toMatchObject({ episodeId, runId });
  });
});

describe("a commitment's brief", () => {
  it("is asked for once per published commitment, then shown with what it rests on", () => {
    const { episodeId, segmentIds, runId, itemId } = written();
    expect(nextJournalBrief(temp.db, keys)).toMatchObject({ episodeId, runId, requested: false });
    const saved = saveJournalBriefs(temp.db, {
      runId,
      keys,
      briefs: [
        {
          itemId,
          status: "written",
          title: `Envoyer à {P1} le devis ${briefCanary}`,
          context: "On parlait du budget.",
          segmentIds: [segmentIds[0] ?? 0, segmentIds[1] ?? 0],
        },
      ],
      timeZone: zone,
      nowMs: s(120),
    });
    expect(saved).toEqual({ saved: true, items: 1 });
    expect(nextJournalBrief(temp.db, keys)).toBeNull();
    const [, commitment] = loadJournalItems(temp.db, day);
    expect(commitment?.text).toBe("envoyer le devis");
    expect(commitment?.brief?.title).toBe(`Envoyer à {P1} le devis ${briefCanary}`);
    expect(commitment?.brief?.citations.map((c) => c.segmentId)).toEqual(segmentIds.slice(0, 2));
    expect(journalBriefCounts(temp.db)).toMatchObject({ written: 1, none: 0 });
  });

  it("keeps the title when refused, and refuses a citation outside the transcript", () => {
    const { runId, itemId } = written();
    const bad = saveJournalBriefs(temp.db, {
      runId,
      keys,
      briefs: [{ itemId, status: "unsaid", segmentIds: [999_999] }],
      timeZone: zone,
      nowMs: s(120),
    });
    expect(bad).toEqual({ saved: false, reason: "bad_citation" });
    saveJournalBriefs(temp.db, {
      runId,
      keys,
      briefs: [{ itemId, status: "refused" }],
      timeZone: zone,
      nowMs: s(120),
    });
    expect(loadJournalItems(temp.db, day)[1]?.brief).toBeNull();
    expect(nextJournalBrief(temp.db, keys)).toBeNull();
  });

  it("is not stored once a sentence of its conversation changed", () => {
    const { episodeId, segmentIds, runId, itemId } = written();
    const asrRunId = loadJournalSource(temp.db, episodeId, zone, s(100))?.asrRunId ?? 0;
    editSegment(temp.db, {
      episodeId,
      runId: asrRunId,
      segmentId: segmentIds[0] ?? 0,
      text: "on parle du prix",
      nowMs: s(115),
    });
    expect(
      saveJournalBriefs(temp.db, {
        runId,
        keys,
        briefs: [{ itemId, status: "unsaid", segmentIds: [segmentIds[1] ?? 0] }],
        timeZone: zone,
        nowMs: s(120),
      }),
    ).toEqual({ saved: false, reason: "run_missing" });
  });

  it("is written again when its version changes, its old sentences gone", () => {
    const { segmentIds, runId, itemId } = written();
    saveJournalBriefs(temp.db, {
      runId,
      keys,
      briefs: [{ itemId, status: "written", title: "Ancien", context: null, segmentIds }],
      timeZone: zone,
      nowMs: s(120),
    });
    const next = { journal: key, brief: "journal-brief/2", sinceMs: 0 };
    // Older than how far back a new writer reaches: kept as it is.
    expect(nextJournalBrief(temp.db, { ...next, sinceMs: s(200) })).toBeNull();
    expect(nextJournalBrief(temp.db, next)?.runId).toBe(runId);
    expect(journalBriefTargets(temp.db, runId, next)?.targets.map((t) => t.itemId)).toEqual([
      itemId,
    ]);
    saveJournalBriefs(temp.db, {
      runId,
      keys: next,
      briefs: [
        {
          itemId,
          status: "written",
          title: "Nouveau",
          context: null,
          segmentIds: [segmentIds[1] ?? 0],
        },
      ],
      timeZone: zone,
      nowMs: s(121),
    });
    const brief = loadJournalItems(temp.db, day)[1]?.brief;
    expect(brief?.title).toBe("Nouveau");
    expect(brief?.citations.map((c) => c.segmentId)).toEqual([segmentIds[1]]);
    expect(nextJournalBrief(temp.db, next)).toBeNull();
  });

  it("goes with a passage deleted anywhere in its conversation, from the file", () => {
    const { episodeId, segmentIds, runId, itemId } = written();
    saveJournalBriefs(temp.db, {
      runId,
      keys,
      briefs: [
        {
          itemId,
          status: "written",
          title: `Envoyer le devis ${briefCanary}`,
          context: null,
          segmentIds: [segmentIds[1] ?? 0],
        },
      ],
      timeZone: zone,
      nowMs: s(120),
    });
    // The deletion's own path, its checkpoint included: nothing added by the test.
    deletePassage(temp.db, { episodeId, fromMs: s(30), toMs: s(35), origin: "app", nowMs: s(130) });
    expect(count(temp.db, "journal_brief_citations")).toBe(0);
    expect(fileContains(temp.path, briefCanary)).toBe(false);
    expect(fileContains(`${temp.path}-wal`, briefCanary)).toBe(false);
    expect(fileContains(`${temp.path}-wal`, briefCanary)).toBe(false);
  });
});

/** The conversation's promise, and in the same run a done line citing its last sentence. */
function withDone() {
  const { episodeId, segmentIds } = seedConversation();
  const runId = start(episodeId);
  const published = publishJournalRun(temp.db, {
    runId,
    items: items(segmentIds),
    done: [
      {
        text: `envoyé le devis ${briefCanary}`,
        whoRef: "P2",
        toRef: null,
        segmentIds: [segmentIds[2] ?? 0],
      },
    ],
    metrics: {},
    timeZone: zone,
    nowMs: s(110),
  });
  expect(published.published).toBe(true);
  const [line] = loadJournalDone(temp.db, day);
  const itemId = journalBriefTargets(temp.db, runId, keys)?.targets[0]?.itemId ?? 0;
  return { episodeId, line, itemId, segmentIds };
}

/** The model's answer on a pair, with the fingerprint of the sides as they read now. */
function answer(
  itemId: number,
  doneId: number,
  verdict: "same" | "other",
  nowMs = s(120),
  byProvider = true,
) {
  const item = loadJournalItems(temp.db, day).find((one) => one.itemId === itemId);
  const line = loadJournalDone(temp.db, day).find((one) => one.doneId === doneId);
  if (item === undefined || line === undefined) throw new Error("no side");
  const fingerprint = doneFingerprint(commitmentDoneSide(item), doneLineSide(line));
  return saveJournalDoneChecks(
    temp.db,
    [{ doneId, itemId, verdict, fingerprint, byProvider }],
    nowMs,
  );
}

const hintOf = (itemId: number) =>
  loadJournalItems(temp.db, day).find((one) => one.itemId === itemId)?.doneHint ?? null;

/** A voice named Alex, as one person or another. */
const alex = (personId: number) => ({
  label: "x",
  name: "Alex",
  personId,
  self: false,
  ordinal: 1,
  guess: null,
});

describe("« Fait ? »", () => {
  it("keeps what a voice says it did, and offers it on the commitment the model says it keeps", () => {
    const { line, itemId } = withDone();
    expect(line?.text).toBe(`envoyé le devis ${briefCanary}`);
    expect(line?.voices["P2"]?.label).toBe("B");
    const doneId = line?.doneId ?? 0;
    expect(answer(itemId, doneId, "same")).toBe(1);
    expect(journalDoneChecks(temp.db).has(`${doneId}:${itemId}`)).toBe(true);
    expect(hintOf(itemId)?.doneId).toBe(doneId);
  });

  it("keeps this Mac's answer to itself; offers the user's Claude's", () => {
    const { line, itemId } = withDone();
    answer(itemId, line?.doneId ?? 0, "same", s(120), false);
    expect(hintOf(itemId)).toBeNull();
    answer(itemId, line?.doneId ?? 0, "same", s(121), true);
    expect(hintOf(itemId)?.doneId).toBe(line?.doneId);
  });

  it("stores no answer on sides that changed since the model read them", () => {
    const { line, itemId } = withDone();
    const doneId = line?.doneId ?? 0;
    expect(
      saveJournalDoneChecks(
        temp.db,
        [{ doneId, itemId, verdict: "same", fingerprint: "old", byProvider: true }],
        s(120),
      ),
    ).toBe(0);
    expect(hintOf(itemId)).toBeNull();
  });

  it("stops offering it once a sentence is corrected (« je ne te l'ai pas envoyé »)", () => {
    const { episodeId, line, itemId, segmentIds } = withDone();
    answer(itemId, line?.doneId ?? 0, "same");
    const asrRunId = loadJournalSource(temp.db, episodeId, zone, s(100))?.asrRunId ?? 0;
    editSegment(temp.db, {
      episodeId,
      runId: asrRunId,
      segmentId: segmentIds[2] ?? 0,
      text: "je ne te l'ai pas envoyé",
      nowMs: s(121),
    });
    expect(hintOf(itemId)).toBeNull();
  });

  it("stops offering it once the user wrote their own words for the commitment", () => {
    const { line, itemId } = withDone();
    answer(itemId, line?.doneId ?? 0, "same");
    setJournalMark(temp.db, { itemId, markId: null }, { text: "payer le plombier" }, s(121));
    expect(hintOf(itemId)).toBeNull();
  });

  it("offers nothing once the commitment is marked done", () => {
    const { line, itemId } = withDone();
    answer(itemId, line?.doneId ?? 0, "same");
    setJournalMark(temp.db, { itemId, markId: null }, { status: "done" }, s(121));
    expect(loadJournalItems(temp.db, day)[1]?.doneHint).toBeNull();
  });

  it("keeps the user's « Non » through a new journal, anchored to the audio", () => {
    const { episodeId, line, itemId, segmentIds } = withDone();
    answer(itemId, line?.doneId ?? 0, "same");
    expect(
      declineJournalDone(temp.db, { itemId, doneId: line?.doneId ?? 0, nowMs: s(121) }),
    ).toBeTypeOf("number");
    expect(hintOf(itemId)).toBeNull();
    // The journal written again: new ids, the same sentences; the model says yes again.
    const runId = start(episodeId);
    publishJournalRun(temp.db, {
      runId,
      items: items(segmentIds),
      done: [
        { text: "envoyé le devis", whoRef: "P2", toRef: null, segmentIds: [segmentIds[2] ?? 0] },
      ],
      metrics: {},
      timeZone: zone,
      nowMs: s(130),
    });
    const next = journalBriefTargets(temp.db, runId, keys)?.targets[0]?.itemId ?? 0;
    const nextLine = loadJournalDone(temp.db, day)[0]?.doneId ?? 0;
    expect(next).not.toBe(itemId);
    answer(next, nextLine, "same", s(131));
    expect(journalDoneDeclined(temp.db, next, nextLine)).toBe(true);
    expect(hintOf(next)).toBeNull();
  });

  it("forgets the « Non » with the audio it is anchored to", () => {
    const { episodeId, line, itemId } = withDone();
    declineJournalDone(temp.db, { itemId, doneId: line?.doneId ?? 0, nowMs: s(121) });
    expect(count(temp.db, "journal_done_declines")).toBe(1);
    deletePassage(temp.db, { episodeId, fromMs: s(30), toMs: s(35), origin: "app", nowMs: s(130) });
    expect(count(temp.db, "journal_done_declines")).toBe(0);
    expect(count(temp.db, "journal_done_decline_spans")).toBe(0);
  });

  it("tells two people of the same name apart", () => {
    expect(journalPersonKey("P2", { P2: alex(1) })).not.toBe(
      journalPersonKey("P2", { P2: alex(2) }),
    );
  });

  it("goes with a passage deleted in its conversation, from the file", () => {
    const { episodeId } = withDone();
    deletePassage(temp.db, { episodeId, fromMs: s(10), toMs: s(15), origin: "app", nowMs: s(130) });
    expect(count(temp.db, "journal_done")).toBe(0);
    expect(count(temp.db, "journal_done_citations")).toBe(0);
    expect(fileContains(temp.path, briefCanary)).toBe(false);
    expect(fileContains(`${temp.path}-wal`, briefCanary)).toBe(false);
  });
});

describe("the user's marks", () => {
  it("survive a new pass that writes the same commitment again", () => {
    const { episodeId, segmentIds } = seedConversation();
    publish(start(episodeId), items(segmentIds));
    const commitment = loadJournalItems(temp.db, day).find((item) => item.kind === "commitment");
    expect(
      setJournalMark(
        temp.db,
        { itemId: commitment?.itemId ?? null, markId: null },
        { status: "done" },
        s(150),
      ),
    ).toMatchObject({ ok: true });
    // A model or prompt change writes the episode again: the mark finds the new line.
    publish(start(episodeId), items(segmentIds));
    const again = loadJournalItems(temp.db, day).find((item) => item.kind === "commitment");
    // Ids are never reused: a window holding the old one cannot mark the new one by mistake.
    expect(again?.itemId).toBeGreaterThan(commitment?.itemId ?? Infinity);
    expect(again).toMatchObject({ status: "done", text: "envoyer le devis" });
  });

  it("stand alone when the model no longer writes their line, and go back to the model's when reset", () => {
    const { episodeId, segmentIds } = seedConversation();
    publish(start(episodeId), items(segmentIds));
    const commitment = loadJournalItems(temp.db, day).find((item) => item.kind === "commitment");
    const mark = setJournalMark(
      temp.db,
      { itemId: commitment?.itemId ?? null, markId: null },
      { text: "envoyer le devis signé" },
      s(150),
    );
    expect(mark).toMatchObject({ ok: true });
    publish(
      start(episodeId),
      items(segmentIds).filter((item) => item.kind === "event"),
    );
    const alone = loadJournalItems(temp.db, day).find((item) => item.kind === "commitment");
    expect(alone).toMatchObject({ itemId: null, text: "envoyer le devis signé", edited: true });
    expect(alone?.citations.map((citation) => citation.segmentId)).toEqual([segmentIds[1]]);
    const markId = mark.ok ? mark.markId : null;
    expect(setJournalMark(temp.db, { itemId: null, markId }, { text: null }, s(160))).toMatchObject(
      {
        ok: true,
        markId: null,
      },
    );
    expect(count(temp.db, "journal_marks")).toBe(0);
  });

  it("go with a tombstone over the audio they cite, their text from the file", () => {
    const { episodeId, segmentIds } = seedConversation();
    publish(start(episodeId), items(segmentIds));
    const event = loadJournalItems(temp.db, day).find((item) => item.kind === "event");
    setJournalMark(
      temp.db,
      { itemId: event?.itemId ?? null, markId: null },
      { text: `budget ${markCanary} validé` },
      s(150),
    );
    expect(count(temp.db, "journal_marks")).toBe(1);
    deletePassage(temp.db, { episodeId, fromMs: s(10), toMs: s(15), origin: "app", nowMs: s(160) });
    expect(count(temp.db, "journal_marks")).toBe(0);
    expect(count(temp.db, "journal_mark_spans")).toBe(0);
    temp.db.client.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(fileContains(temp.path, markCanary)).toBe(false);
    expect(fileContains(`${temp.path}-wal`, markCanary)).toBe(false);
  });

  it("lose the model's words they kept when any sentence of the conversation goes, and keep the user's word", () => {
    const { episodeId, segmentIds } = seedConversation();
    const withCanary = items(segmentIds).map((item) =>
      item.kind === "commitment" ? { ...item, text: `envoyer le devis ${markCanary}` } : item,
    );
    publish(start(episodeId), withCanary);
    const commitment = loadJournalItems(temp.db, day).find((item) => item.kind === "commitment");
    setJournalMark(
      temp.db,
      { itemId: commitment?.itemId ?? null, markId: null },
      { status: "done" },
      s(150),
    );
    // The last sentence, which the commitment does not cite.
    deletePassage(temp.db, { episodeId, fromMs: s(30), toMs: s(35), origin: "app", nowMs: s(160) });
    expect(count(temp.db, "journal_marks")).toBe(1);
    temp.db.client.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(fileContains(temp.path, markCanary)).toBe(false);
    expect(fileContains(`${temp.path}-wal`, markCanary)).toBe(false);
    // Nothing to show until the journal is written again; then the one commitment there takes it.
    expect(loadJournalItems(temp.db, day)).toEqual([]);
    publish(start(episodeId), items(segmentIds));
    expect(loadJournalItems(temp.db, day).find((item) => item.kind === "commitment")).toMatchObject(
      {
        status: "done",
      },
    );
  });

  it("go to the line's mark on a second word, and refuse a mark the line no longer holds", () => {
    const { episodeId, segmentIds } = seedConversation();
    publish(start(episodeId), items(segmentIds));
    const commitment = loadJournalItems(temp.db, day).find((item) => item.kind === "commitment");
    const target = { itemId: commitment?.itemId ?? null, markId: null };
    const first = setJournalMark(temp.db, target, { status: "done" }, s(150));
    // A second window still holding the line without its mark.
    const second = setJournalMark(temp.db, target, { text: "envoyer le devis signé" }, s(151));
    expect(second).toMatchObject({ ok: true, markId: first.ok ? first.markId : -1 });
    expect(count(temp.db, "journal_marks")).toBe(1);
    // Written again without that commitment: the old line and its mark no longer go together.
    publish(
      start(episodeId),
      items(segmentIds).filter((item) => item.kind === "event"),
    );
    const markId = first.ok ? first.markId : null;
    expect(
      setJournalMark(
        temp.db,
        { itemId: commitment?.itemId ?? null, markId },
        { status: "open" },
        s(160),
      ),
    ).toEqual({ ok: false, reason: "item_missing" });
  });

  it("go to their own line when two near lines of a conversation cite the same sentence", () => {
    const { episodeId, segmentIds } = seedConversation();
    const promise = segmentIds[1] ?? 0;
    const near = (text: string): JournalItemInput => ({
      kind: "commitment",
      text,
      whoRef: "P2",
      toRef: "P1",
      due: null,
      dueText: null,
      segmentIds: [promise],
    });
    const long = "faire la migration et le merge avant le week-end";
    const short = "faire la migration";
    // Close enough for a mark of one to fit the other, not as well as its own.
    expect(journalTextSimilarity(long, short)).toBeGreaterThanOrEqual(0.3);
    expect(journalTextSimilarity(long, short)).toBeLessThan(1);
    publish(start(episodeId), [near(long), near(short)]);
    const lines = () => loadJournalItems(temp.db, day).filter((item) => item.kind === "commitment");
    const byText = (text: string) => lines().find((item) => item.text === text);
    const remove = (text: string, at: number) =>
      setJournalMark(
        temp.db,
        { itemId: byText(text)?.itemId ?? null, markId: null },
        { status: "dismissed" },
        s(at),
      );
    expect(remove(short, 150)).toMatchObject({ ok: true });
    // The other line, removed after: its own mark, never the first one's again.
    expect(remove(long, 151)).toMatchObject({ ok: true });
    expect(lines().map((item) => item.status)).toEqual(["dismissed", "dismissed"]);
    expect(count(temp.db, "journal_marks")).toBe(2);
    // A second word on a line still goes to its own mark.
    expect(remove(long, 152)).toMatchObject({ ok: true });
    expect(count(temp.db, "journal_marks")).toBe(2);
  });

  it("of a commitment said twice go to it once written as one, the user's last word on each", () => {
    const { episodeId, segmentIds } = seedConversation();
    const [, first = 0, again = 0] = segmentIds;
    const said = (text: string, cites: readonly number[]): JournalItemInput => ({
      kind: "commitment",
      text,
      whoRef: "P2",
      toRef: "P1",
      due: null,
      dueText: null,
      segmentIds: cites,
    });
    // Written before the rule: two copies, each with the user's word.
    publish(start(episodeId), [
      said("envoyer à {P1} le devis", [first]),
      said("envoyer le devis à {P1}", [again]),
    ]);
    const copies = loadJournalItems(temp.db, day).filter((item) => item.kind === "commitment");
    expect(copies).toHaveLength(2);
    setJournalMark(
      temp.db,
      { itemId: copies[0]?.itemId ?? null, markId: null },
      { status: "done" },
      s(150),
    );
    setJournalMark(
      temp.db,
      { itemId: copies[1]?.itemId ?? null, markId: null },
      { due: "2026-12-07" },
      s(151),
    );
    // Written again as one, citing both sentences: it keeps both words, and no copy shows alone.
    publish(start(episodeId), [said("envoyer à {P1} le devis", [first, again])]);
    const one = () => loadJournalItems(temp.db, day).filter((item) => item.kind === "commitment");
    expect(one()).toHaveLength(1);
    expect(one()[0]).toMatchObject({ status: "done", due: "2026-12-07" });
    // A word on it reaches every copy's mark: opened again, it stays open.
    const line = one()[0];
    expect(
      setJournalMark(
        temp.db,
        { itemId: line?.itemId ?? null, markId: line?.markId ?? null },
        { status: "open" },
        s(160),
      ),
    ).toMatchObject({ ok: true });
    expect(one()).toHaveLength(1);
    expect(one()[0]).toMatchObject({ status: "open", due: "2026-12-07" });
  });

  describe("of a commitment said twice, once written as one", () => {
    const said = (text: string, cites: readonly number[]): JournalItemInput => ({
      kind: "commitment",
      text,
      whoRef: "P2",
      toRef: "P1",
      due: null,
      dueText: null,
      segmentIds: cites,
    });
    /** Two copies written before, the user's word on each, then the conversation written again as one. */
    const rewritten = (
      words: readonly ({ status: "done" | "dismissed" } | null)[],
    ): StoredJournalItem[] => {
      const { episodeId, segmentIds } = seedConversation();
      const [, first = 0, again = 0] = segmentIds;
      publish(start(episodeId), [
        said("envoyer à {P1} le devis", [first]),
        said("envoyer le devis à {P1}", [again]),
      ]);
      const copies = loadJournalItems(temp.db, day).filter((item) => item.kind === "commitment");
      for (const [index, word] of words.entries()) {
        if (word === null) continue;
        setJournalMark(
          temp.db,
          { itemId: copies[index]?.itemId ?? null, markId: null },
          word,
          s(150 + index),
        );
      }
      // « Réécrire ce jour »: the new rule writes it once.
      publish(start(episodeId), [said("envoyer à {P1} le devis", [first, again])]);
      return loadJournalItems(temp.db, day).filter((item) => item.kind === "commitment");
    };

    it("stays open when one copy was removed as extra and the other kept", () => {
      const one = rewritten([{ status: "dismissed" }, null]);
      expect(one).toHaveLength(1);
      expect(one[0]).toMatchObject({ status: "open", itemId: expect.any(Number) });
    });

    it("is done when one copy was done, the other removed", () => {
      const one = rewritten([{ status: "dismissed" }, { status: "done" }]);
      expect(one).toHaveLength(1);
      expect(one[0]?.status).toBe("done");
    });

    it("never takes the mark of another voice's commitment over the same sentence", () => {
      const { episodeId, segmentIds } = seedConversation();
      const [, promise = 0] = segmentIds;
      const by = (who: string): JournalItemInput => ({
        ...said("préparer la démo", [promise]),
        whoRef: who,
        toRef: null,
      });
      publish(start(episodeId), [by("P1"), by("P2")]);
      const [mine, theirs] = loadJournalItems(temp.db, day).filter(
        (item) => item.kind === "commitment",
      );
      setJournalMark(
        temp.db,
        { itemId: mine?.itemId ?? null, markId: null },
        { status: "done" },
        s(150),
      );
      setJournalMark(
        temp.db,
        { itemId: theirs?.itemId ?? null, markId: null },
        { status: "dismissed" },
        s(151),
      );
      // Written again with only the first voice's.
      publish(start(episodeId), [by("P1")]);
      const kept = loadJournalItems(temp.db, day).filter((item) => item.kind === "commitment");
      expect(kept).toHaveLength(1);
      expect(kept[0]?.status).toBe("done");
      // A word on it leaves the other voice's mark as it was.
      setJournalMark(
        temp.db,
        { itemId: kept[0]?.itemId ?? null, markId: kept[0]?.markId ?? null },
        { status: "open" },
        s(160),
      );
      expect(
        temp.db.client
          .prepare("SELECT count(*) AS n FROM journal_marks WHERE status = 'dismissed'")
          .get(),
      ).toEqual({ n: 1 });
    });

    it("is removed only when every copy was", () => {
      const one = rewritten([{ status: "dismissed" }, { status: "dismissed" }]);
      expect(one).toHaveLength(1);
      expect(one[0]?.status).toBe("dismissed");
    });
  });

  it("refuse an item deleted since the window showed it", () => {
    const { episodeId, segmentIds } = seedConversation();
    publish(start(episodeId), items(segmentIds));
    const [item] = loadJournalItems(temp.db, day);
    deletePassage(temp.db, { episodeId, fromMs: s(10), toMs: s(25), origin: "app", nowMs: s(160) });
    expect(
      setJournalMark(
        temp.db,
        { itemId: item?.itemId ?? null, markId: null },
        { status: "dismissed" },
        s(170),
      ),
    ).toEqual({ ok: false, reason: "item_missing" });
  });
});

describe("⌘Z on the user's word", () => {
  /** The commitment of a published conversation, as the window reads it. */
  function commitment() {
    const { episodeId, segmentIds } = seedConversation();
    publish(start(episodeId), items(segmentIds));
    const line = loadJournalItems(temp.db, day).find((item) => item.kind === "commitment");
    if (line?.itemId == null) throw new Error("no commitment");
    return { episodeId, segmentIds, itemId: line.itemId };
  }
  const read = () => loadJournalItems(temp.db, day).find((item) => item.kind === "commitment");

  it("takes a tick back to the open line, and puts it back", () => {
    const { itemId } = commitment();
    const done = setJournalMark(temp.db, { itemId, markId: null }, { status: "done" }, s(150));
    if (!done.ok) throw new Error("not marked");
    expect(done.line).toMatchObject({ itemId, status: "open", text: "envoyer le devis" });
    expect(done.before.marks).toEqual([]);
    expect(read()?.status).toBe("done");
    expect(restoreJournalMarks(temp.db, done.before, done.after)).toBe(true);
    expect(read()).toMatchObject({ status: "open", markId: null });
    expect(count(temp.db, "journal_marks")).toBe(0);
    expect(restoreJournalMarks(temp.db, done.after, done.before)).toBe(true);
    expect(read()).toMatchObject({ status: "done", markId: done.markId });
  });

  it("takes an untick back to done, though the mark went with it", () => {
    const { itemId } = commitment();
    setJournalMark(temp.db, { itemId, markId: null }, { status: "done" }, s(150));
    const open = setJournalMark(
      temp.db,
      { itemId, markId: read()?.markId ?? null },
      { status: "open" },
      s(151),
    );
    if (!open.ok) throw new Error("not marked");
    // Back to the model's line: the mark is deleted, and comes back whole.
    expect(count(temp.db, "journal_marks")).toBe(0);
    expect(restoreJournalMarks(temp.db, open.before, open.after)).toBe(true);
    expect(read()?.status).toBe("done");
    expect(count(temp.db, "journal_mark_spans")).toBe(1);
  });

  it("puts a date and words back as they were", () => {
    const { itemId } = commitment();
    const dated = setJournalMark(temp.db, { itemId, markId: null }, { due: "2026-12-24" }, s(150));
    const worded = setJournalMark(
      temp.db,
      { itemId, markId: read()?.markId ?? null },
      { text: "envoyer le devis signé" },
      s(151),
    );
    if (!dated.ok || !worded.ok) throw new Error("not marked");
    expect(read()).toMatchObject({ due: "2026-12-24", text: "envoyer le devis signé" });
    expect(restoreJournalMarks(temp.db, worded.before, worded.after)).toBe(true);
    expect(read()).toMatchObject({ due: "2026-12-24", text: "envoyer le devis" });
    expect(restoreJournalMarks(temp.db, dated.before, dated.after)).toBe(true);
    expect(read()).toMatchObject({ due: "2026-11-03", text: "envoyer le devis", markId: null });
  });

  it("refuses once the line changed since, or its audio is gone", () => {
    const { episodeId, itemId } = commitment();
    const done = setJournalMark(temp.db, { itemId, markId: null }, { status: "done" }, s(150));
    if (!done.ok) throw new Error("not marked");
    expect(
      setJournalMark(
        temp.db,
        { itemId, markId: done.markId },
        { text: "envoyer le devis signé" },
        s(151),
      ),
    ).toMatchObject({ ok: true });
    expect(restoreJournalMarks(temp.db, done.before, done.after)).toBe(false);
    expect(read()).toMatchObject({ status: "done", text: "envoyer le devis signé" });
    deleteEpisode(temp.db, episodeId, { origin: "app", nowMs: s(160) });
    expect(restoreJournalMarks(temp.db, done.after, done.before)).toBe(false);
    expect(count(temp.db, "journal_marks")).toBe(0);
  });

  it("takes a « Non » to « Fait ? » back, and says it again", () => {
    const { line, itemId } = withDone();
    answer(itemId, line?.doneId ?? 0, "same");
    const declineId = declineJournalDone(temp.db, {
      itemId,
      doneId: line?.doneId ?? 0,
      nowMs: s(121),
    });
    const decline = declineId === null ? null : captureJournalDecline(temp.db, declineId);
    if (decline === null) throw new Error("not declined");
    expect(hintOf(itemId)).toBeNull();
    expect(removeJournalDecline(temp.db, decline)).toBe(true);
    expect(hintOf(itemId)).not.toBeNull();
    expect(removeJournalDecline(temp.db, decline)).toBe(false);
    expect(putJournalDecline(temp.db, decline)).toBe(true);
    expect(hintOf(itemId)).toBeNull();
  });
});
