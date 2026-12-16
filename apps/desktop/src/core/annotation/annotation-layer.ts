import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { AnnotationStatus, AnnotationWords } from "@sondine/api";
import {
  addContextItems,
  ANNOTATION_FILM_MS,
  annotationEnabled,
  annotationOf,
  annotationsOfEpisode,
  annotationsWithFilm,
  annotationWords,
  contextEpisodeOf,
  episodeAudioKept,
  episodePrivacy,
  expireAnnotationFilm,
  listZones,
  planAnnotationAnchor,
  replaceAnnotationKeyframes,
  setAnnotationEnabled,
  type AnnotationFile,
  type Database as Db,
} from "@sondine/db";
import { Context, Effect, Layer } from "effect";
import { DATA_LAYOUT } from "../../shared/data-layout";
import { AnalysisQueue } from "../analysis/analysis-layer";
import { CoreConfig } from "../config";
import { ContextStore, type PreparedItem } from "../context/context-layer";
import { stageFile } from "../context/context-files";
import { Database } from "../database";
import { LiveText } from "../live/live-layer";
import { log } from "../log";
import { MainChannel } from "../main-channel";

// Annotating a call (ADR 065), core's part. `sondine-annotate` films, inks
// and finishes each annotation in `<data>/annotations/`; main relays its
// events. Core adopts a finished annotation as a context item of kind
// `annotation`, pinned on the episode's microphone over the stretch it was
// filmed, its files kept as context files; tells the helper what was said
// (the conversation's own transcript, or what the live model read for it);
// makes its keyframes again when the final transcript comes; and lets its
// film go after 7 days, or when a private zone takes the audio.

const execFileAsync = promisify(execFile);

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
  /** System Settings ▸ Screen & System Audio Recording, where the grant is given. */
  openScreenSettings(): void;
  started(input: { annotation: string; episodeId: number; startUs: number }): void;
  finished(input: {
    annotation: string;
    episodeId: number;
    startUs: number;
    endUs: number;
  }): Promise<void>;
  words(input: { episodeId: number; fromUs: number; toUs: number }): AnnotationWords;
  /** Lets films go whose time is up (also hourly). */
  expireFilms(): Promise<number>;
  /** The private zones changed: main's helper leaves out their apps. */
  zonesChanged(): void;
}

export class Annotations extends Context.Service<Annotations, AnnotationsService>()(
  "sondine/core/Annotations",
) {}

/** Hex's manifest, as far as core reads it. */
interface Manifest {
  readonly keyframes: readonly { readonly file: string }[];
  readonly contactSheet: string;
  readonly videoSegments: readonly { readonly file: string }[];
  readonly marks: readonly { readonly description: string }[];
}

function manifestOf(json: string): Manifest {
  const parsed: unknown = JSON.parse(json);
  const annotation =
    typeof parsed === "object" && parsed !== null && "annotation" in parsed
      ? parsed.annotation
      : null;
  if (typeof annotation !== "object" || annotation === null) throw new Error("not an annotation");
  const field = (name: string): unknown =>
    name in annotation ? Reflect.get(annotation, name) : undefined;
  const files = (value: unknown) =>
    Array.isArray(value)
      ? value.flatMap((entry: unknown) =>
          typeof entry === "object" &&
          entry !== null &&
          typeof Reflect.get(entry, "file") === "string"
            ? [{ file: String(Reflect.get(entry, "file")) }]
            : [],
        )
      : [];
  const marks = field("marks");
  return {
    keyframes: files(field("keyframes")),
    contactSheet: typeof field("contactSheet") === "string" ? String(field("contactSheet")) : "",
    videoSegments: files(field("videoSegments")),
    marks: Array.isArray(marks)
      ? marks.flatMap((mark: unknown) =>
          typeof mark === "object" &&
          mark !== null &&
          typeof Reflect.get(mark, "description") === "string"
            ? [{ description: String(Reflect.get(mark, "description")) }]
            : [],
        )
      : [],
  };
}

/** A path under `root` named relative to `from`; null when it would leave `root`. */
function within(root: string, from: string, name: string): string | null {
  const path = resolve(from, name);
  const rel = relative(root, path);
  return rel.length === 0 || rel.startsWith("..") || rel.startsWith(sep) ? null : path;
}

/** The files a manifest names, with their role: the film's pieces, the keyframes, the sheet. */
function filesOf(
  manifest: Manifest,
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
    const root = join(config.dataDir, DATA_LAYOUT.annotationsDir);
    yield* Effect.promise(() => mkdir(root, { recursive: true, mode: 0o700 }));

    /** Episodes an annotation is open on, by annotation: read live for its cue words. */
    const open = new Map<string, number>();
    const demand = () => live.demand([...new Set(open.values())]);

    const tellMain = () =>
      main.post({
        type: "annotate",
        enabled: annotationEnabled(db),
        excludedBundleIds: filmExcludedApps(db),
      });
    tellMain();

    /** Moves a file of the helper's into context staging, hashed there (the film may be large). */
    const stage = async (path: string, maxBytes: number) => {
      const into = join(store.paths.staging, `${randomUUID()}-${basename(path)}`);
      await rename(path, into);
      return stageFile(into, store.paths, { maxBytes });
    };

    /** Removes what the helper left of an annotation, and its call's folder once empty. */
    const cleanUp = async (folder: string, record: string, pieces: readonly string[]) => {
      await rm(folder, { recursive: true, force: true });
      await rm(record, { force: true });
      for (const piece of pieces) await rm(piece, { force: true });
      const call = dirname(folder);
      const left = await readdir(call).catch(() => null);
      // A call's folder keeps its film manifest until its last annotation is in.
      if (left !== null && left.every((name) => name === "film.json")) {
        await rm(call, { recursive: true, force: true });
      } else if (left !== null && left.length === 0) {
        await rmdir(call).catch(() => undefined);
      }
    };

    const finished: AnnotationsService["finished"] = async (input) => {
      open.delete(input.annotation);
      demand();
      const folder = within(root, root, input.annotation);
      if (folder === null) throw new Error("annotation outside its folder");
      const call = dirname(folder);
      const recordPath = `${folder}.json`;
      const manifestJson = await readFile(join(folder, "annotation.json"), "utf8");
      const record = await readFile(recordPath, "utf8");
      const manifest = manifestOf(manifestJson);
      const named = filesOf(manifest);
      const sources = named.map((file) => {
        const path = within(call, folder, file.name);
        if (path === null) throw new Error("a file outside the call's folder");
        return { ...file, path };
      });
      const prepared: PreparedItem[] = [];
      const files: AnnotationFile[] = [];
      try {
        for (const source of sources) {
          const staged = await stage(
            source.path,
            source.role === "film" ? MAX_FILM_BYTES : 64 * 1024 * 1024,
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
        await cleanUp(
          folder,
          recordPath,
          sources.filter((s) => s.role === "film").map((s) => s.path),
        );
        throw error;
      }
      const anchor = planAnnotationAnchor(db, {
        episodeId: input.episodeId,
        startUs: input.startUs,
        endUs: input.endUs,
      });
      const name = ["Annotation", ...manifest.marks.map((mark) => mark.description)]
        .join(" · ")
        .slice(0, 200);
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
                  name,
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
      await cleanUp(
        folder,
        recordPath,
        sources.filter((s) => s.role === "film").map((s) => s.path),
      );
      log.info("annotation.adopted", {
        episodeId: input.episodeId,
        added: written.ok,
        files: files.length,
        keyframes: manifest.keyframes.length,
      });
    };

    const words: AnnotationsService["words"] = (input) =>
      annotationWords(db, { ...input, live: live.segments(input.episodeId) });

    /** The keyframes again, with the final transcript: `sondine-annotate keyframes` on a copy of the film. */
    const rework = async (itemId: number, episodeId: number) => {
      const binary = config.annotateBinary;
      const row = annotationOf(db, itemId);
      if (binary === null || row === null || row.filmExpiredAtMs !== null) return;
      const parsed: unknown = JSON.parse(row.record);
      const recordName =
        typeof parsed === "object" &&
        parsed !== null &&
        typeof Reflect.get(parsed, "name") === "string"
          ? String(Reflect.get(parsed, "name"))
          : "annotation-001.json";
      const folder = join(root, `rework-${itemId}-${randomUUID()}`);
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

    return Annotations.of({
      status: async () => ({ enabled: annotationEnabled(db), screen: await screenAccess() }),
      setEnabled: async (enabled) => {
        if (!enabled) {
          setAnnotationEnabled(db, false, Date.now());
          tellMain();
          return { enabled: false, screen: await screenAccess() };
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
        return { enabled: on, screen };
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
    });
  }),
);
