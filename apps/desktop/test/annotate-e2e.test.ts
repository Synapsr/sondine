import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  closeSpeechRegion,
  heardWords,
  openSpeechRegion,
  setAnnotationEnabled,
  upsertTrackRun,
  type Database as Db,
  type SegmentInput,
} from "@sondine/db";
import {
  createParakeetEngine,
  PARAKEET_ARTIFACTS,
  PARAKEET_ULTRA_ARTIFACT,
  type AsrEngine,
} from "@sondine/engines";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { Api } from "../src/core/api-services";
import { Database } from "../src/core/database";
import { makeCoreRuntime } from "../src/core/runtime";
import { createAnnotate } from "../src/main/annotate";
import { fileAnnotateTrace } from "../src/main/annotate-trace";
import { DATA_LAYOUT } from "../src/shared/data-layout";
import { captureOptions, recordingMain, tempDataDir } from "./support";

// Opt-in: several captures in one call, end to end (ADR 065, the failure of
// Téo's test on 2026-12-16), with the real core, main's real relay and a
// real sondine-annotate — the packaged, signed one when given.
//
//   SONDINE_ANNOTATE_E2E=1 SONDINE_ANNOTATE_HELPER=<sondine-annotate> \
//   SONDINE_SPEECH_BINARY=<speech> SONDINE_PARAKEET_MODEL=<model.gguf> [SONDINE_PARAKEET_ARTIFACT=<id>] \
//     nice -n 19 pnpm --filter @sondine/desktop exec vitest run test/annotate-e2e.test.ts
//
// The helper films the real screen (Screen Recording goes to the terminal
// that runs this) into a data folder of its own, in the group container when
// the helper is sandboxed, deleted at the end with the films. The call is
// seeded in core's database on the Mac's continuous clock. Its triggers, one
// every 25 s, the first 2 s after the helper started: strokes held with ⌃ (the default; the last with ⇧, chosen by hand during the call) and the key
// played by the helper (`--demo-plan`, the events made inside it as the
// monitors would), and « regarde ici » said by `say`, read by Parakeet as the
// live text does, turned into words by core's `heardWords` and sent through
// main's relay (`heard`). A ⇧ press that turns out a click (`dropped`) starts
// a capture thrown away: its piece's number is never given again. Core
// restarts in the middle of the call (`SONDINE_E2E_RESTART_AFTER`, a slot),
// and the app quits during the last capture, as main's shutdown does: the
// helper's last revision, its words and core's adoption before core stops.
// One annotation per call (ADR 065): every capture kept must be a moment of
// the call's one annotation, each stroke filmed, each mark's keyframe from
// under its ink, nothing left in `annotations/`. Prints the counts and the
// local trace (`diagnostics/annotate.jsonl`); keeps nothing.

const enabled = process.env["SONDINE_ANNOTATE_E2E"] === "1";
const helper = process.env["SONDINE_ANNOTATE_HELPER"] ?? "";
const speechBinary = process.env["SONDINE_SPEECH_BINARY"] ?? "";
const modelPath = process.env["SONDINE_PARAKEET_MODEL"] ?? "";
/**
 * The Parakeet the file is: Ultra, or v3 with
 * SONDINE_PARAKEET_ARTIFACT=parakeet-tdt-0.6b-v3-f16 (to compare them).
 */
const PARAKEET =
  PARAKEET_ARTIFACTS.find(
    (artifact) => artifact.artifactId === process.env["SONDINE_PARAKEET_ARTIFACT"],
  ) ?? PARAKEET_ULTRA_ARTIFACT;
/** The helper's slots, one every `EVERY_S`; `none` is a slot this test fills with a phrase. */
/** A ⇧ stroke first, 2 s after the helper started: the first press must draw. */
const PLAN = (
  process.env["SONDINE_E2E_PLAN"] ?? "stroke,dropped,key,none,stroke,key,none,shift-stroke"
).split(",");
/** Core restarts after this slot's capture (its index), before the next one. */
const RESTART_AFTER = Number(process.env["SONDINE_E2E_RESTART_AFTER"] ?? "3");
const EVERY_S = Number(process.env["SONDINE_E2E_EVERY_S"] ?? "25");
const RATE = 16_000;
const GROUP = join(homedir(), "Library", "Group Containers", "P5G8WAJ2G2.app.sondine");

/** The Mac's continuous clock now, in µs (time since boot, sleep included). */
function continuousUs(): number {
  const boot = /sec = (\d+), usec = (\d+)/u.exec(
    execFileSync("sysctl", ["-n", "kern.boottime"]).toString(),
  );
  const bootUs = Number(boot?.[1] ?? "0") * 1_000_000 + Number(boot?.[2] ?? "0");
  return Date.now() * 1_000 - bootUs;
}

/** PCM16 mono 16 kHz of `text`, said by macOS's French voice. */
function said(dir: string, text: string): Int16Array {
  const aiff = join(dir, "said.aiff");
  const wav = join(dir, "said.wav");
  execFileSync("say", ["-v", "Thomas", "-o", aiff, text]);
  execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff, wav]);
  const bytes = readFileSync(wav);
  const data = bytes.indexOf("data", 12, "latin1");
  const pcm = new Int16Array(bytes.readUInt32LE(data + 4) / 2);
  for (let i = 0; i < pcm.length; i++) pcm[i] = bytes.readInt16LE(data + 8 + i * 2);
  rmSync(aiff);
  rmSync(wav);
  return pcm;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.runIf(enabled)("several captures in one call, end to end (ADR 065)", () => {
  it("adopts every capture as an annotation", async () => {
    // A sandboxed helper writes only in the group container: the data folder goes there.
    const sandboxed = helper.includes(".app/Contents/MacOS/");
    const parent = sandboxed ? join(GROUP, "e2e") : tmpdir();
    mkdirSync(parent, { recursive: true });
    const previousTmp = process.env["TMPDIR"];
    process.env["TMPDIR"] = parent;
    const data = tempDataDir();
    if (previousTmp === undefined) delete process.env["TMPDIR"];
    else process.env["TMPDIR"] = previousTmp;
    const voiceDir = mkdtempSync(join(tmpdir(), "e2e-voice-"));
    const startCore = async () => {
      const runtime = makeCoreRuntime(
        data.config({ annotateBinary: helper }),
        recordingMain(),
        captureOptions(data),
      );
      const services = await runtime.runPromise(Api);
      const db = await runtime.runPromise(Effect.map(Database, (database: Db) => database));
      return { runtime, services, db };
    };
    let core = await startCore();
    let engine: AsrEngine | null = null;
    try {
      const { db } = core;
      setAnnotationEnabled(db, true, Date.now());
      // The call: a microphone whose chunks are timed on the continuous clock from now.
      const t0Us = continuousUs() - 5_000_000;
      const wall0 = Date.now() - 5_000;
      const seconds = 5 + PLAN.length * EVERY_S + 60;
      const { trackRunId } = upsertTrackRun(db, {
        uid: "run-e2e",
        trackKey: "input:BuiltInMicrophoneDevice",
        sourceKind: "input",
        device: {
          uid: "BuiltInMicrophoneDevice",
          name: "Micro",
          transport: "built_in",
          hasInput: true,
          seenAtMs: wall0,
        },
        startedWallMs: wall0,
        nowMs: wall0,
      });
      const { speechRegionId } = openSpeechRegion(db, {
        trackRunId,
        sampleStart: 0,
        wallStartMs: wall0,
        vadVersion: "silero-6.2",
      });
      closeSpeechRegion(db, {
        trackRunId,
        sampleStart: 0,
        sampleEnd: seconds * RATE,
        wallEndMs: wall0 + seconds * 1_000,
        endReason: "silence",
      });
      const episodeId = Number(
        db
          .statement(
            `INSERT INTO episodes (state, context, size, started_at_ms, ended_at_ms, grouping_version,
               classifier_version, created_at_ms, updated_at_ms)
             VALUES ('open', 'call', 'conversation', ?, NULL, 'g1', 'c1', ?, ?)`,
          )
          .run(wall0, wall0, wall0).lastInsertRowid,
      );
      db.statement(
        `INSERT INTO episode_regions (episode_id, speech_region_id, grouping_version, slice_sample_start)
         VALUES (?, ?, 'g1', 0)`,
      ).run(episodeId, speechRegionId);
      const file = Number(
        db
          .statement(
            `INSERT INTO spool_files (track_run_id, seq, rel_path, sample_start, committed_bytes, state, created_wall_ms)
             VALUES (?, 1, 'spool/e2e.pcm', 0, 0, 'open', ?) RETURNING id`,
          )
          .get(trackRunId, wall0)?.["id"],
      );
      for (let second = 0; second < seconds; second += 2) {
        db.statement(
          `INSERT INTO chunks (spool_file_id, track_run_id, byte_offset, byte_length, sample_start,
             sample_count, continuous_us, wall_ms, crc32) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        ).run(
          file,
          trackRunId,
          second * 2 * RATE,
          4 * RATE,
          second * RATE,
          2 * RATE,
          t0Us + second * 1_000_000,
          wall0 + second * 1_000,
        );
      }

      // Main's relay, its trace in the data folder, the helper with the plan.
      const started: number[] = [];
      const finished: number[] = [];
      const wordsAsked: number[] = [];
      const tracePath = join(data.dir, DATA_LAYOUT.annotateTraceFile);
      let exited: Promise<void> = Promise.resolve();
      const annotate = createAnnotate({
        binary: helper,
        folder: join(data.dir, DATA_LAYOUT.annotationsDir),
        demo: true,
        core: {
          started: (input) => {
            started.push(Date.now());
            void core.services.annotation.started(input);
          },
          finished: (input) =>
            core.services.annotation
              .finished(input)
              .then(() => {
                finished.push(Date.now());
              })
              .catch((error: unknown) => console.log("finished refused", String(error))),
          words: (input) => {
            wordsAsked.push(Date.now());
            return core.services.annotation.words(input);
          },
        },
        log: () => undefined,
        trace: fileAnnotateTrace(tracePath),
        spawn: (binary, args) => {
          const child = spawn(
            binary,
            [...args, "--demo-plan", PLAN.join(","), "--demo-every", String(EVERY_S)],
            { stdio: ["pipe", "pipe", "ignore"], env: {} },
          );
          exited = new Promise((resolve) => child.once("exit", () => resolve()));
          return child;
        },
      });
      annotate.config({ enabled: true, excludedBundleIds: [], drawKey: "control" });
      const callAt = Date.now();
      annotate.call(episodeId);

      // The phrases, in the plan's `none` slots: said, read by Parakeet, heard by core.
      engine = createParakeetEngine({
        speechBinary,
        artifact: {
          artifactId: PARAKEET.artifactId,
          version: PARAKEET.version,
          dir: join(modelPath, ".."),
          path: modelPath,
          sizeBytes: PARAKEET.sizeBytes,
          sha256: PARAKEET.sha256,
          licenseId: "CC-BY-4.0",
        },
      });
      await engine.load();
      const voice = said(voiceDir, "Regarde ici, tu vois ce bouton ?");
      const result = await engine.transcribe({
        id: "e2e",
        samples: voice,
        sampleRate: RATE,
        speakers: false,
        timestamps: true,
      });
      const phraseAt = PLAN.flatMap((kind, index) =>
        kind === "none" ? [2 + index * EVERY_S] : [],
      );
      const lastAt = 2 + (PLAN.length - 1) * EVERY_S;
      const heardDelays: number[] = [];
      // Core goes down after the slot's capture ended, and comes back before the next one.
      const restartAt = 2 + RESTART_AFTER * EVERY_S + 14;
      let restarted = false;
      const restartIfDue = async (before: number) => {
        if (restarted || before < restartAt) return;
        await sleep(Math.max(0, callAt + restartAt * 1_000 - Date.now()));
        restarted = true;
        await core.runtime.dispose();
        await sleep(1_000);
        core = await startCore();
        setAnnotationEnabled(core.db, true, Date.now());
      };
      for (const at of phraseAt) {
        await restartIfDue(at);
        await sleep(Math.max(0, callAt + at * 1_000 - Date.now()));
        // Said just now: its last sample is now, its words as Parakeet timed them (pieces).
        const endSample = Math.round(((continuousUs() - t0Us) / 1_000_000) * RATE);
        const startSample = endSample - voice.length;
        const segments = result.segments.map((segment): SegmentInput => {
          let text = "";
          const words: { charStart: number; charEnd: number; startMs: number; endMs: number }[] =
            [];
          for (const token of segment.tokens ?? []) {
            const piece = text.length === 0 ? token.text.trimStart() : token.text;
            const charStart = text.length + (piece.length - piece.trimStart().length);
            text += piece;
            words.push({
              charStart,
              charEnd: text.trimEnd().length,
              startMs: Math.round((token.startSec - segment.startSec) * 1_000),
              endMs: Math.round((token.endSec - segment.startSec) * 1_000),
            });
          }
          return {
            trackRunId,
            sampleStart: startSample + Math.round(segment.startSec * RATE),
            sampleEnd: startSample + Math.round(segment.endSec * RATE),
            startMs: 0,
            endMs: 0,
            text: text.trimEnd(),
            words,
            speakerLabel: "e2e",
          };
        });
        const heardAt = Date.now();
        annotate.heard({ episodeId, words: heardWords(core.db, episodeId, segments, 0) });
        heardDelays.push(Date.now() - heardAt);
      }
      await restartIfDue(lastAt);
      // ⇧ chosen by hand during the call, before a `shift-stroke` slot (⌃ is the default).
      const shiftAt = PLAN.indexOf("shift-stroke");
      if (shiftAt >= 0) {
        await sleep(Math.max(0, callAt + (2 + shiftAt * EVERY_S - 3) * 1_000 - Date.now()));
        annotate.config({ enabled: true, excludedBundleIds: [], drawKey: "shift" });
      }
      // The app quits during the last capture, as main's shutdown does:
      // the helper finishes its last revision with its words, core takes it, then core stops.
      // 8 s after the last slot: GCD may play a far slot a few seconds late (its leeway).
      await sleep(Math.max(0, callAt + (lastAt + 8) * 1_000 - Date.now()));
      const quitAt = Date.now();
      await Promise.race([annotate.stop(), sleep(25_000)]);
      const quitMs = Date.now() - quitAt;
      await Promise.race([exited, sleep(5_000)]);
      const quitDb = core.db;
      const left = readdirSync(join(data.dir, DATA_LAYOUT.annotationsDir));

      const annotations = Number(
        quitDb
          .statement("SELECT count(*) AS n FROM context_items WHERE kind = 'annotation'")
          .get()?.["n"],
      );
      // The call's one annotation: its moments, and each mark's keyframe under its ink.
      const manifestText = quitDb.statement("SELECT manifest FROM context_annotations").get()?.[
        "manifest"
      ];
      const manifest = (
        JSON.parse(typeof manifestText === "string" ? manifestText : "{}") as {
          annotation?: {
            videoSegments?: { file: string; startMs: number; durationMs: number }[];
            strokes?: { t0: number; t1: number }[];
            marks?: { t0: number; t1: number; frame?: string | null }[];
            keyframes?: { t: number; file: string }[];
          };
        }
      ).annotation;
      const moments = manifest?.videoSegments ?? [];
      // Pieces numbered in the order captures started, a dropped one's number never given again.
      const numbers = moments.map((m) => Number(/-m(\d+)\.mp4$/u.exec(m.file)?.[1] ?? "0"));
      const dropped = PLAN.flatMap((kind, index) => (kind === "dropped" ? [index + 1] : []));

      const keyframes = manifest?.keyframes ?? [];
      const underInk = (manifest?.marks ?? []).map((mark) => {
        const keyframe = keyframes.find((k) => k.file === mark.frame);
        return keyframe !== undefined && keyframe.t >= mark.t0 && keyframe.t <= mark.t1 + 650;
      });
      // Each stroke is filmed: a moment's film covers part of it.
      const filmed = (manifest?.strokes ?? []).map((stroke) =>
        moments.some((m) => m.startMs <= stroke.t1 && m.startMs + m.durationMs >= stroke.t0),
      );
      const traceLines = existsSync(tracePath)
        ? readFileSync(tracePath, "utf8").trim().split("\n")
        : [];
      const captures = traceLines.filter((line) => line.includes('"capture-start"')).length;
      const trace = existsSync(tracePath) ? readFileSync(tracePath, "utf8").trim() : "";
      const spansPath = join(data.dir, DATA_LAYOUT.spansFile);
      const spans = (existsSync(spansPath) ? readFileSync(spansPath, "utf8") : "")
        .split("\n")
        .filter(
          (line) =>
            line.includes("api.annotation.started") ||
            line.includes("api.annotation.finished") ||
            line.includes("api.annotation.words"),
        )
        .map((line) => (JSON.parse(line) as { name: string }).name);
      // The last revision asked core for its words after the quit began, the helper's input open.
      const wordsAfterQuit = wordsAsked.filter((at) => at >= quitAt).length;
      console.log(
        [
          `plan ${PLAN.join(",")}, one every ${EVERY_S} s, core restarted ${restartAt} s in, app quit ${lastAt + 8} s in (took ${quitMs} ms)`,
          `pieces ${numbers.join(",")} (dropped slots ${dropped.join(",")}), left in annotations/ [${left.join(", ")}], words asked after the quit ${wordsAfterQuit}`,
          `captures ${captures}, revisions finished ${finished.length}, annotations ${annotations}, moments ${moments.length}, keyframes ${keyframes.length}`,
          `marks with a keyframe under their ink ${underInk.filter(Boolean).length}/${underInk.length}, strokes filmed ${filmed.filter(Boolean).length}/${filmed.length}`,
          `moments (ms): ${moments.map((m) => `${Math.round(m.startMs)}+${Math.round(m.durationMs)}`).join(" ")}`,
          `strokes (ms): ${(manifest?.strokes ?? []).map((x) => `${Math.round(x.t0)}–${Math.round(x.t1)}`).join(" ")}`,
          `marks → keyframe (ms): ${(manifest?.marks ?? []).map((x) => `${Math.round(x.t0)}–${Math.round(x.t1)}→${keyframes.find((k) => k.file === x.frame)?.t ?? "none"}`).join(" ")}`,
          `spans: ${spans.join(" ")}`,
          "trace:",
          trace
            .split("\n")
            .map((line) => {
              const { at, ...rest } = JSON.parse(line) as { at: number };
              return `  +${((at - callAt) / 1_000).toFixed(1)} s ${JSON.stringify(rest)}`;
            })
            .join("\n"),
        ].join("\n"),
      );
      expect(annotations).toBe(1);
      expect(captures).toBe(PLAN.length);
      expect(moments).toHaveLength(captures - dropped.length);
      expect(new Set(numbers).size).toBe(numbers.length);
      expect(numbers.some((n) => dropped.includes(n))).toBe(false);
      expect(numbers).toEqual(
        PLAN.flatMap((kind, index) => (kind === "dropped" ? [] : [index + 1])),
      );
      expect(left).toEqual([]);
      expect(wordsAfterQuit).toBeGreaterThanOrEqual(1);
      expect(restarted).toBe(true);
      expect(underInk.every(Boolean)).toBe(true);
      expect(filmed.every(Boolean)).toBe(true);
      expect(started).toHaveLength(1);
    } finally {
      await engine?.unload();
      await core.runtime.dispose();
      // The films are of this Mac's screen: nothing stays.
      rmSync(data.dir, { recursive: true, force: true });
      rmSync(voiceDir, { recursive: true, force: true });
    }
  }, 600_000);
});
