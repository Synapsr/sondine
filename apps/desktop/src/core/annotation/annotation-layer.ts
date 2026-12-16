import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { AnnotationStatus, AnnotationWords } from "@sondine/api";
import {
  addContextItems,
  annotationFilmNames,
  ANNOTATION_FILM_MS,
  annotationDrawKey,
  annotationEnabled,
  annotationOf,
  annotationsOfEpisode,
  annotationsWithFilm,
  annotationWords,
  contextEpisodeOf,
  episodeAudioKept,
  episodePrivacy,
  expireAnnotationFilm,
  growAnnotation,
  heardWords,
  listZones,
  planAnnotationAnchor,
  replaceAnnotationKeyframes,
  setAnnotationDrawKey,
  setAnnotationEnabled,
  type AnnotationFile,
  type AnnotationRow,
  type Database as Db,
} from "@sondine/db";
import { ANNOTATE_HEARD_MAX } from "@sondine/protocol";
import { Context, Effect, Layer, Stream, SubscriptionRef } from "effect";
import { DATA_LAYOUT } from "../../shared/data-layout";
import { AnalysisQueue } from "../analysis/analysis-layer";
import { CoreConfig } from "../config";
import { ContextStore, type PreparedItem } from "../context/context-layer";
import { stageFile } from "../context/context-files";
import { Database } from "../database";
import { LiveText } from "../live/live-layer";
import { log } from "../log";
import { manifestOf, type AnnotationManifest } from "./annotation-manifest";
import { MainChannel } from "../main-channel";
import { readFnKey } from "../dictation/fn-key";
import { CoreState } from "../status/core-state";

// Annotating a call (ADR 065), core's part. `sondine-annotate` films, inks
// and finishes each annotation in `<data>/annotations/`; main relays its
// events. Core adopts a finished annotation as a context item of kind
// `annotation`, pinned on the episode's microphone over the stretch it was
// filmed, its files kept as context files; reads the recorded call's
// microphone live while the setting is on and sends the helper its words, for
// the pointing phrases; tells the helper what was said over an annotation
// (the conversation's own transcript, or what the live model read for it);
// makes its keyframes again when the final transcript comes; and lets its
// film go after 7 days, or when a private zone takes the audio.

const execFileAsync = promisify(execFile);

/** How far back the words sent for the pointing phrases reach, from the last one read. */
const HEARD_WINDOW_US = 30_000_000;

/** A film piece may be larger than a file the user adds (1 GiB): a long, busy annotation. */
const MAX_FILM_BYTES = 8 * 1024 * 1024 * 1024;
/** How often the film's expiry is looked at. */
const EXPIRY_INTERVAL_MS = 60 * 60 * 1_000;
/** How long `sondine-annotate keyframes` may take. */
const KEYFRAMES_TIMEOUT_MS = 120_000;

export interface AnnotationsService {
  status(): Promise<AnnotationStatus>;
  /** On asks macOS for Screen Recording first, and stays off until it is granted (ADR 065). */
  setEnabled(enabled: boolean): Promise<AnnotationStatus>;
  /** Keeps the draw key (already checked against the dictation's and the capture key). */
  setDrawKey(drawKey: string | null): Promise<AnnotationStatus>;
  /** System Settings ▸ Screen & System Audio Recording, where the grant is given. */
  openScreenSettings(): void;
  started(input: { annotation: string; episodeId: number; startUs: number }): void;
  finished(input: {
    annotation: string;
    episodeId: number;
    startUs: number;
    endUs: number;
    final: boolean;
  }): Promise<void>;
  words(input: { episodeId: number; fromUs: number; toUs: number }): AnnotationWords;
  /** Lets films go whose time is up (also hourly). */
  expireFilms(): Promise<number>;
  /** The private zones changed: main's helper leaves out their apps. */
  zonesChanged(): void;
  /**
   * What an agent reads of an annotation (`get_context_item`): the contact
   * sheet, one keyframe (`frame`) or Hex's zoom around a moment (`zoomAt`,
   * while the film is kept), and a text in Hex's `summary.md` form.
   */
  forAgent(
    itemId: number,
    episodeId: number,
    ask: { readonly frame?: number | undefined; readonly zoomAt?: number | undefined },
  ): Promise<AnnotationForAgent>;
}

export interface AnnotationForAgent {
  readonly image: { readonly mediaType: "image/jpeg" | "image/png"; readonly data: string } | null;
  readonly text: string;
}

/** An image an agent receives, at most (ADR 024's 1 MiB). */
const AGENT_IMAGE_BYTES = 1024 * 1024;
/** How long `sondine-annotate zoom` may take. */
const ZOOM_TIMEOUT_MS = 60_000;

const clock = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** Hex's `summary.md`: the length, each keyframe's time and what was said there, the marks. */
export function annotationSummary(
  manifest: AnnotationManifest,
  durationMs: number,
  filmExpired: boolean,
): string {
  const lines = [
    `Annotation, ${
      manifest.videoSegments.length > 1
        ? `${manifest.videoSegments.length} moments over ${clock(durationMs)}`
        : clock(durationMs)
    }${filmExpired ? " (film expired: kept 7 days)" : ""}`,
    "",
    ...manifest.keyframes.map(
      (keyframe) =>
        `#${keyframe.index} (${clock(keyframe.t)})${keyframe.said == null || keyframe.said === "" ? "" : ` « ${keyframe.said} »`}`,
    ),
  ];
  if (manifest.marks.length > 0) {
    lines.push("", "Marks:", ...manifest.marks.map((mark) => `- ${mark.description}`));
  }
  return `${lines.join("\n")}\n`;
}

export class Annotations extends Context.Service<Annotations, AnnotationsService>()(
  "sondine/core/Annotations",
) {}

/** A path under `root` named relative to `from`; null when it would leave `root`. */
function within(root: string, from: string, name: string): string | null {
  const path = resolve(from, name);
  const rel = relative(root, path);
  return rel.length === 0 || rel.startsWith("..") || rel.startsWith(sep) ? null : path;
}

/** The files a manifest names, with their role: the film's pieces, the keyframes, the sheet. */
function filesOf(
  manifest: AnnotationManifest,
): { name: string; role: AnnotationFile["role"]; mediaType: string }[] {
  return [
    ...manifest.videoSegments.map((piece) => ({
      name: piece.file,
      role: "film" as const,
      mediaType: "video/mp4",
    })),
    ...manifest.keyframes.map((frame) => ({
      name: frame.file,
      role: "frame" as const,
      mediaType: "image/jpeg",
    })),
    ...(manifest.contactSheet === ""
      ? []
      : [{ name: manifest.contactSheet, role: "sheet" as const, mediaType: "image/jpeg" }]),
  ];
}

/** The apps the film leaves out: every app in a private zone that is on, whatever its outcome. */
export function filmExcludedApps(db: Db): string[] {
  return [
    ...new Set(
      listZones(db).flatMap((zone) =>
        zone.on && zone.situation.kind === "app" ? [zone.situation.bundleId] : [],
      ),
    ),
  ];
}

export const annotationLayer = Layer.effect(
  Annotations,
  Effect.gen(function* () {
    const config = yield* CoreConfig;
    const db = yield* Database;
    const store = yield* ContextStore;
    const main = yield* MainChannel;
    const queue = yield* AnalysisQueue;
    const live = yield* LiveText;
    const state = yield* CoreState;
    const root = join(config.dataDir, DATA_LAYOUT.annotationsDir);
    yield* Effect.promise(() => mkdir(root, { recursive: true, mode: 0o700 }));

    /** Episodes an annotation is open on, by annotation: read live for its cue words. */
    const open = new Map<string, number>();
    /**
     * The recorded call while annotating is on: read live for its whole length,
     * so a pointing phrase is heard as it is said (ADR 065).
     */
    let call: number | null = null;
    /** The call being recorded, whatever the setting. */
    let recorded: number | null = null;
    const demand = () =>
      live.demand([...new Set([...open.values(), ...(call === null ? [] : [call])])]);
    const followCall = () => {
      const next = annotationEnabled(db) ? recorded : null;
      if (next === call) return;
      call = next;
      demand();
    };
    yield* SubscriptionRef.changes(state.status).pipe(
      Stream.runForEach((status) =>
        Effect.sync(() => {
          recorded = status.listening.call?.episodeId ?? null;
          followCall();
        }),
      ),
      Effect.forkScoped,
    );
    // The microphone's words, as the live model reads them, go to main's helper.
    live.onRead((episodeId, segments) => {
      if (episodeId !== call) return;
      const words = heardWords(db, episodeId, segments, 0);
      const last = words.at(-1)?.endUs;
      if (last === undefined) return;
      const recent = words
        .filter((word) => word.endUs > last - HEARD_WINDOW_US)
        .slice(-ANNOTATE_HEARD_MAX);
      main.post({ type: "annotate-heard", episodeId, words: recent });
    });

    const tellMain = () => {
      main.post({
        type: "annotate",
        enabled: annotationEnabled(db),
        excludedBundleIds: filmExcludedApps(db),
        drawKey: annotationDrawKey(db),
      });
      followCall();
    };
    tellMain();

    /**
     * Brings a file of the helper's into context staging, hashed there (the film may be large):
     * moved, or cloned when the helper still needs it (a call's film, until its last revision).
     */
    const stage = async (path: string, maxBytes: number, keep = false) => {
      const into = join(store.paths.staging, `${randomUUID()}-${basename(path)}`);
      if (keep) await copyFile(path, into, constants.COPYFILE_FICLONE);
      else await rename(path, into);
      return stageFile(into, store.paths, { maxBytes });
    };

    /** Removes a revision's folder and record, and, at the last, the call's film and folder. */
    const cleanUp = async (folder: string, record: string, pieces: readonly string[]) => {
      await rm(folder, { recursive: true, force: true });
      await rm(record, { force: true });
      for (const piece of pieces) await rm(piece, { force: true });
      // The call's folder goes only when empty: its call may go on, its helper filming the
      // next capture into it (an empty folder is made again at each capture's start).
      await rmdir(dirname(folder)).catch(() => undefined);
    };

    /**
     * Each call's one annotation (ADR 065), by the helper's call folder: the item its
     * revisions grow. A call whose item the user removed grows nothing more.
     */
    const callItems = new Map<string, number>();
    /** The latest revision applied, by call: one finished later (out of order) changes nothing. */
    const callRevisions = new Map<string, number>();

    const finished: AnnotationsService["finished"] = async (input) => {
      const callKey = input.annotation.split("/")[0] ?? input.annotation;
      open.delete(`${callKey}/annotation-001`);
      demand();
      const folder = within(root, root, input.annotation);
      if (folder === null) throw new Error("annotation outside its folder");
      const call = dirname(folder);
      const recordPath = `${folder}.json`;
      const revision = Number(/-r(\d+)$/u.exec(input.annotation)?.[1] ?? "0");
      if (revision !== 0 && revision <= (callRevisions.get(callKey) ?? 0)) {
        await cleanUp(folder, recordPath, []);
        log.info("annotation.stale-revision", { episodeId: input.episodeId, revision });
        return;
      }
      if (revision !== 0) callRevisions.set(callKey, revision);
      const manifestJson = await readFile(join(folder, "annotation.json"), "utf8");
      const record = await readFile(recordPath, "utf8");
      const manifest = manifestOf(manifestJson);
      const itemId = callItems.get(callKey);
      // The pieces it holds already are not taken again (each would be hashed whole).
      const held = new Set(itemId === undefined ? [] : annotationFilmNames(db, itemId));
      const sources = filesOf(manifest).map((file) => {
        const path = within(call, folder, file.name);
        if (path === null) throw new Error("a file outside the call's folder");
        return { ...file, path };
      });
      const pieces = sources.filter((s) => s.role === "film").map((s) => s.path);
      const prepared: PreparedItem[] = [];
      const files: AnnotationFile[] = [];
      try {
        for (const source of sources) {
          if (source.role === "film" && held.has(source.name)) continue;
          const staged = await stage(
            source.path,
            source.role === "film" ? MAX_FILM_BYTES : 64 * 1024 * 1024,
            source.role === "film" && !input.final,
          );
          prepared.push({ kind: "file", staged, preview: null });
          files.push({
            name: source.name,
            role: source.role,
            sha256: staged.sha256,
            bytes: staged.bytes,
            mediaType: source.mediaType,
          });
        }
      } catch (error) {
        await store.discard(prepared);
        await cleanUp(folder, recordPath, input.final ? pieces : []);
        throw error;
      }
      let added = false;
      if (itemId !== undefined) {
        // A moment more on the call's card.
        const grown = await store.commit(prepared, () =>
          growAnnotation(db, { itemId, endUs: input.endUs, manifest: manifestJson, record, files })
            ? { ok: true as const, itemIds: [itemId] }
            : { ok: false as const },
        );
        if (!grown.ok) log.info("annotation.removed-call", { episodeId: input.episodeId });
      } else {
        const anchor = planAnnotationAnchor(db, {
          episodeId: input.episodeId,
          startUs: input.startUs,
          endUs: input.endUs,
        });
        // Its name in the window; the marks' sentences stay in its manifest, for agents.
        const written = await store.commit(prepared, () =>
          anchor === null
            ? { ok: false as const }
            : addContextItems(db, {
                anchor,
                origin: "app",
                nowMs: Date.now(),
                items: [
                  {
                    kind: "annotation",
                    name: "Annotation",
                    annotation: {
                      startUs: input.startUs,
                      endUs: input.endUs,
                      manifest: manifestJson,
                      record,
                      files,
                    },
                  },
                ],
              }),
        );
        added = written.ok;
        const id = written.ok ? written.itemIds[0] : undefined;
        if (id !== undefined) callItems.set(callKey, id);
      }
      await cleanUp(folder, recordPath, input.final ? pieces : []);
      if (input.final) callItems.delete(callKey);
      // The final revision is the last: a late one is stale, whatever its number.
      if (input.final) callRevisions.set(callKey, Number.MAX_SAFE_INTEGER);
      log.info("annotation.adopted", {
        episodeId: input.episodeId,
        added,
        grown: itemId !== undefined,
        final: input.final,
        files: files.length,
        keyframes: manifest.keyframes.length,
      });
    };

    const words: AnnotationsService["words"] = (input) =>
      annotationWords(db, { ...input, live: live.segments(input.episodeId) });

    /** The helper's record's file name, as the helper wrote it. */
    const recordNameOf = (row: AnnotationRow) => {
      const parsed: unknown = JSON.parse(row.record);
      return typeof parsed === "object" &&
        parsed !== null &&
        typeof Reflect.get(parsed, "name") === "string"
        ? basename(String(Reflect.get(parsed, "name")))
        : "annotation-001.json";
    };

    /**
     * A private folder holding the helper's record, the film's pieces (cloned)
     * and what was said, for `keyframes` and `zoom`; the caller removes it.
     */
    const filmCopy = async (
      row: AnnotationRow,
      recordName: string,
      episodeId: number,
      purpose: "rework" | "zoom",
    ) => {
      const folder = join(root, `${purpose}-${row.itemId}-${randomUUID()}`);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      try {
        await writeFile(join(folder, recordName), row.record, { mode: 0o600 });
        for (const file of row.files.filter((f) => f.role === "film")) {
          await copyFile(
            join(store.paths.root, file.sha256),
            join(folder, basename(file.name)),
            constants.COPYFILE_FICLONE,
          );
        }
        const said = words({ episodeId, fromUs: row.startUs, toUs: row.endUs });
        await writeFile(
          join(folder, "words.json"),
          JSON.stringify({
            source: "sondine",
            text: said.segments.map((s) => s.text).join(" "),
            ...said,
          }),
          { mode: 0o600 },
        );
        return folder;
      } catch (error) {
        await rm(folder, { recursive: true, force: true });
        throw error;
      }
    };

    /** The keyframes again, with the final transcript: `sondine-annotate keyframes` on a copy of the film. */
    const rework = async (itemId: number, episodeId: number) => {
      const binary = config.annotateBinary;
      const row = annotationOf(db, itemId);
      if (binary === null || row === null || row.filmExpiredAtMs !== null) return;
      const recordName = recordNameOf(row);
      const folder = await filmCopy(row, recordName, episodeId, "rework");
      try {
        await execFileAsync(
          binary,
          [
            "keyframes",
            "--folder",
            folder,
            "--record",
            recordName,
            "--transcript",
            join(folder, "words.json"),
          ],
          { timeout: KEYFRAMES_TIMEOUT_MS, env: {} },
        );
        const out = join(folder, recordName.replace(/\.json$/u, ""));
        const manifestJson = await readFile(join(out, "annotation.json"), "utf8");
        const named = filesOf(manifestOf(manifestJson)).filter((file) => file.role !== "film");
        const prepared: PreparedItem[] = [];
        const files: AnnotationFile[] = [];
        for (const file of named) {
          const path = within(out, out, file.name);
          if (path === null) continue;
          const staged = await stage(path, 64 * 1024 * 1024);
          prepared.push({ kind: "file", staged, preview: null });
          files.push({
            name: file.name,
            role: file.role,
            sha256: staged.sha256,
            bytes: staged.bytes,
            mediaType: file.mediaType,
          });
        }
        const replaced = await store.commit(prepared, () =>
          replaceAnnotationKeyframes(db, { itemId, manifest: manifestJson, files }),
        );
        log.info("annotation.keyframes-again", { itemId, replaced, keyframes: files.length });
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    };

    queue.onPublished((episodeId) => {
      for (const itemId of annotationsOfEpisode(db, episodeId)) {
        void rework(itemId, episodeId).catch((error: unknown) =>
          log.warn("annotation.keyframes-failed", {
            itemId,
            error: error instanceof Error ? error.name : "unknown",
          }),
        );
      }
    });

    /** A kept file's bytes as base64 for an agent; null when gone or past 1 MiB. */
    const imageOf = async (sha256: string) => {
      try {
        const bytes = await readFile(join(store.paths.root, sha256));
        return bytes.byteLength > AGENT_IMAGE_BYTES ? null : bytes.toString("base64");
      } catch {
        return null;
      }
    };

    const forAgent: AnnotationsService["forAgent"] = async (itemId, episodeId, ask) => {
      const row = annotationOf(db, itemId);
      if (row === null) return { image: null, text: "This annotation is no longer kept.\n" };
      const manifest = manifestOf(row.manifest);
      const filmExpired = row.filmExpiredAtMs !== null;
      const durationMs = Math.round((row.endUs - row.startUs) / 1_000);
      const summary = annotationSummary(manifest, durationMs, filmExpired);
      const named = (name: string) => row.files.find((file) => file.name === name) ?? null;
      if (ask.zoomAt !== undefined) {
        const binary = config.annotateBinary;
        if (filmExpired || binary === null) {
          return {
            image: null,
            text: `${filmExpired ? "No zoom: the film has expired (it is kept 7 days); the keyframes and the sheet remain." : "No zoom in this build."}\n\n${summary}`,
          };
        }
        const recordName = recordNameOf(row);
        const folder = await filmCopy(row, recordName, episodeId, "zoom");
        try {
          const out = join(folder, "zoom.png");
          await execFileAsync(
            binary,
            [
              "zoom",
              "--folder",
              folder,
              "--record",
              recordName,
              "--at",
              String(ask.zoomAt),
              "--transcript",
              join(folder, "words.json"),
              "--out",
              out,
            ],
            { timeout: ZOOM_TIMEOUT_MS, env: {} },
          );
          const bytes = await readFile(out);
          log.info("annotation.zoomed", { itemId, bytes: bytes.byteLength });
          return bytes.byteLength > AGENT_IMAGE_BYTES
            ? { image: null, text: `The zoom is larger than 1 MiB.\n\n${summary}` }
            : { image: { mediaType: "image/png", data: bytes.toString("base64") }, text: summary };
        } catch (error) {
          log.warn("annotation.zoom-failed", {
            itemId,
            error: error instanceof Error ? error.name : "unknown",
          });
          return { image: null, text: `No zoom at ${clock(ask.zoomAt)}.\n\n${summary}` };
        } finally {
          await rm(folder, { recursive: true, force: true });
        }
      }
      if (ask.frame !== undefined) {
        const keyframe = manifest.keyframes.find((frame) => frame.index === ask.frame);
        const file = keyframe === undefined ? null : named(keyframe.file);
        const data = file === null ? null : await imageOf(file.sha256);
        return data === null
          ? { image: null, text: `No keyframe ${ask.frame}.\n\n${summary}` }
          : { image: { mediaType: "image/jpeg", data }, text: summary };
      }
      const sheet = manifest.contactSheet === "" ? null : named(manifest.contactSheet);
      const data = sheet === null ? null : await imageOf(sheet.sha256);
      return { image: data === null ? null : { mediaType: "image/jpeg", data }, text: summary };
    };

    const expireFilms = async () => {
      const nowMs = Date.now();
      let expired = 0;
      for (const row of annotationsWithFilm(db)) {
        const episodeId = contextEpisodeOf(db, row.itemId);
        if (episodeId === null) continue;
        const privacy = episodePrivacy(db, [episodeId], nowMs).get(episodeId);
        const kept = episodeAudioKept(db, episodeId);
        const audioTaken = privacy !== undefined && !privacy.keeping.audio;
        const timeUp = nowMs - row.createdAtMs >= ANNOTATION_FILM_MS && !kept;
        if ((audioTaken || timeUp) && expireAnnotationFilm(db, row.itemId, nowMs)) expired += 1;
      }
      if (expired > 0) {
        await store.collect();
        log.info("annotation.films-expired", { films: expired });
      }
      return expired;
    };
    yield* Effect.promise(expireFilms);
    const timer = setInterval(() => void expireFilms(), EXPIRY_INTERVAL_MS);
    yield* Effect.addFinalizer(() => Effect.sync(() => clearInterval(timer)));

    /**
     * Whether Sondine may film the screen: `sondine-annotate probe`, a fresh process taking a
     * real 64×40 shot (macOS keeps an older answer in a running one). Never a prompt. At most
     * every 2 s (Hex's throttle).
     */
    let probed: { atMs: number; screen: AnnotationStatus["screen"] } | null = null;
    const askHelper = async (command: "probe" | "request"): Promise<AnnotationStatus["screen"]> => {
      if (config.annotateBinary === null) return "unknown";
      try {
        const { stdout } = await execFileAsync(config.annotateBinary, [command], {
          timeout: 15_000,
          env: {},
        });
        const parsed: unknown = JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}");
        const screen =
          typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "screen") : null;
        return screen === "granted" || screen === "refused" ? screen : "unknown";
      } catch {
        return "unknown";
      }
    };
    const screenAccess = async (): Promise<AnnotationStatus["screen"]> => {
      const now = Date.now();
      if (probed !== null && now - probed.atMs < 2_000) return probed.screen;
      const screen = await askHelper("probe");
      probed = { atMs: Date.now(), screen };
      return screen;
    };

    /** The setting's state, with the draw key and, when Fn is in it, what macOS does with Fn. */
    const statusOf = async (
      enabled: boolean,
      screen: AnnotationStatus["screen"],
    ): Promise<AnnotationStatus> => {
      const drawKey = annotationDrawKey(db);
      const fn = drawKey !== null && drawKey.split("+").includes("fn");
      return { enabled, screen, drawKey, fnKey: fn ? await readFnKey() : null };
    };

    return Annotations.of({
      status: async () => statusOf(annotationEnabled(db), await screenAccess()),
      setDrawKey: async (drawKey) => {
        setAnnotationDrawKey(db, drawKey, Date.now());
        tellMain();
        return statusOf(annotationEnabled(db), await screenAccess());
      },
      setEnabled: async (enabled) => {
        if (!enabled) {
          setAnnotationEnabled(db, false, Date.now());
          tellMain();
          return statusOf(false, await screenAccess());
        }
        let screen = await screenAccess();
        if (screen !== "granted") {
          // macOS's prompt the first time; its answer after. Credited to Sondine.app.
          screen = await askHelper("request");
          probed = null;
          if (screen === "granted") screen = await screenAccess();
        }
        const on = screen === "granted";
        if (on) {
          setAnnotationEnabled(db, true, Date.now());
          tellMain();
        }
        log.info("annotation.setting", { on, screen });
        return statusOf(on, screen);
      },
      openScreenSettings: () => main.post({ type: "open-privacy-settings", pane: "system-audio" }),
      started: (input) => {
        open.set(input.annotation, input.episodeId);
        demand();
      },
      finished,
      words,
      expireFilms,
      zonesChanged: tellMain,
      forAgent,
    });
  }),
);
