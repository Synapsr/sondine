import { createRouterClient } from "@orpc/server";
import { router } from "@sondine/api";
import {
  bumpInputGeneration,
  closeSpeechRegion,
  createChatDiscussion,
  openSpeechRegion,
  publishAnalysis,
  recordChatReads,
  upsertTrackRun,
} from "@sondine/db";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { Api } from "../src/core/api-services";
import { Database } from "../src/core/database";
import { makeCoreRuntime, type CoreRuntime } from "../src/core/runtime";
import { captureOptions, recordingMain, tempDataDir } from "./support";

// What an agent's excerpt and its search of one recording go through in core,
// output validation included (ADR 027, ADR 011): invented words only.

const T0 = Date.UTC(2026, 11, 23, 13, 20, 0);
const RATE = 16_000;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

function setup() {
  const data = tempDataDir();
  cleanups.push(() => data.cleanup());
  const runtime = makeCoreRuntime(data.config(), recordingMain(), captureOptions(data));
  cleanups.push(() => runtime.dispose());
  return runtime;
}

/** A closed call of `lines` sentences, four seconds each, every one about the payment processor. */
function seedCall(runtime: CoreRuntime, lines: number) {
  return runtime.runPromise(
    Effect.map(Database, (db) => {
      const { trackRunId } = upsertTrackRun(db, {
        uid: "run-excerpt",
        trackKey: "input:BuiltInMicrophoneDevice",
        sourceKind: "input",
        device: {
          uid: "BuiltInMicrophoneDevice",
          name: "Micro",
          transport: "built_in",
          hasInput: true,
          seenAtMs: T0,
        },
        startedWallMs: T0,
        nowMs: T0,
      });
      const endS = lines * 4;
      const { speechRegionId } = openSpeechRegion(db, {
        trackRunId,
        sampleStart: 0,
        wallStartMs: T0,
        vadVersion: "silero-6.2",
      });
      closeSpeechRegion(db, {
        trackRunId,
        sampleStart: 0,
        sampleEnd: endS * RATE,
        wallEndMs: T0 + endS * 1000,
        endReason: "silence",
      });
      const episodeId = Number(
        db
          .statement(
            `INSERT INTO episodes (state, context, size, started_at_ms, ended_at_ms, grouping_version,
               classifier_version, created_at_ms, updated_at_ms)
             VALUES ('closed', 'call', 'conversation', ?, ?, 'g1', 'c1', ?, ?)`,
          )
          .run(T0, T0 + endS * 1000, T0, T0).lastInsertRowid,
      );
      db.statement(
        `INSERT INTO episode_regions (episode_id, speech_region_id, grouping_version, slice_sample_start)
         VALUES (?, ?, 'g1', 0)`,
      ).run(episodeId, speechRegionId);
      const runId = Number(
        db
          .statement(
            `INSERT INTO analysis_runs (episode_id, stage, status, engine_id, engine_version,
               engine_runtime, adapter_class, input_hash, input_generation, started_at_ms)
             VALUES (?, 'asr', 'succeeded', 'nemotron-3.5-transcribe-30b', 'iq4_nl', 'speech.cpp',
               'product', 'excerpt', 1, ?)`,
          )
          .run(episodeId, T0).lastInsertRowid,
      );
      const segments = Array.from({ length: lines }, (_, index) => ({
        trackRunId,
        sampleStart: index * 4 * RATE,
        sampleEnd: (index * 4 + 3) * RATE,
        startMs: T0 + index * 4_000,
        endMs: T0 + index * 4_000 + 3_000,
        text: `Le processeur de paiement, point ${index + 1}.`,
        speakerLabel: index % 2 === 0 ? "S1" : "S2",
      }));
      const published = publishAnalysis(db, {
        episodeId,
        stage: "asr",
        runId,
        inputGeneration: 1,
        segments,
        turns: segments.map(({ text: _text, ...turn }) => turn),
        analysisState: "complete",
      });
      if (!published.published) throw new Error(JSON.stringify(published));
      const discussion = createChatDiscussion(db, {
        title: "Paiement",
        provider: "claude",
        model: "sonnet",
        effort: null,
        nowMs: T0,
      });
      const other = createChatDiscussion(db, {
        title: "Autre",
        provider: "claude",
        model: "sonnet",
        effort: null,
        nowMs: T0,
      });
      recordChatReads(db, discussion, { episodes: [episodeId], people: [], items: [] });
      return { episodeId, discussion, other, bump: () => bumpInputGeneration(db, episodeId) };
    }),
  );
}

describe("an agent's excerpt and search in core", () => {
  it("searches one recording with more than five of its matches", async () => {
    const runtime = setup();
    const services = await runtime.runPromise(Api);
    const client = createRouterClient(router, { context: { services } });
    const { episodeId } = await seedCall(runtime, 30);
    const all = await client.search.query({ text: "processeur" });
    expect(all.episodes[0]?.hits).toHaveLength(5);
    const one = await client.search.query({ text: "processeur", episodeId });
    expect(one.episodes.map((match) => match.episode.id)).toEqual([episodeId]);
    expect(one.episodes[0]?.hits.length).toBeGreaterThan(5);
    expect((await client.search.query({ text: "processeur", episodeId: 999 })).episodes).toEqual(
      [],
    );
  });

  it("writes a passage only for the discussion that read it, as it still is", async () => {
    const runtime = setup();
    const services = await runtime.runPromise(Api);
    const client = createRouterClient(router, { context: { services } });
    const { episodeId, discussion, other, bump } = await seedCall(runtime, 10);
    const passage = await client.chat.excerpt({
      discussionId: discussion,
      episodeId,
      // Mid-sentence, the wrong way round: the whole sentences 2 to 4.
      fromMs: T0 + 13_500,
      toMs: T0 + 5_000,
    });
    expect(passage.found && passage.detail.segments.map((segment) => segment.text)).toEqual([
      "Le processeur de paiement, point 2.",
      "Le processeur de paiement, point 3.",
      "Le processeur de paiement, point 4.",
    ]);
    expect(
      await client.chat.excerpt({ discussionId: other, episodeId, fromMs: T0, toMs: T0 + 9_000 }),
    ).toEqual({ found: false, reason: "not-read" });
    await runtime.runPromise(Effect.sync(bump));
    expect(
      await client.chat.excerpt({
        discussionId: discussion,
        episodeId,
        fromMs: T0,
        toMs: T0 + 9_000,
      }),
    ).toEqual({ found: false, reason: "changed" });
  });
});
