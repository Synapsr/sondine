import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  appendFile,
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { AnnotationStatus, AnnotationWords } from "@sondine/api";
import {
  addContextItems,
  annotationFilmNames,
  annotationDrawKey,
  annotationEnabled,
  annotationOf,
  annotationFilmUpAtMs,
  annotationsOfEpisode,
  callAnnotationOf,
  callAnnotationForgotten,
  annotationWallForgotten,
  callTrackRunOf,
  fillAnnotationWallStarts,
  wallAtContinuous,
  forgetCallAnnotation,
  forgetContextItems,
  onCallAnnotationForgotten,
  removedAnnotationsOutside,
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
  recordRevision,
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
import { readZoomScroll } from "./zoom-scroll";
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
  finished(
    input: {
      annotation: string;
      episodeId: number;
      startUs: number;
      endUs: number;
      final: boolean;
    },
    aroundWallMs?: number,
  ): Promise<void>;
  words(input: { episodeId: number; fromUs: number; toUs: number }): AnnotationWords;
  /**
   * Removed cards no ⌘Z holds any more (`held`, the history's items) are
   * forgotten for good, their film with them (ADR 065).
   */
  forgetRemoved(held: ReadonlySet<string>): number;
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
  // An older annotation's buffer piece is no moment of its own.
  const moments = manifest.videoSegments.filter((piece) => piece.kind !== "buffer").length;
  const lines = [
    `Annotation, ${
      moments > 1 ? `${moments} moments over ${clock(durationMs)}` : clock(durationMs)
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

/**
 * The digits of a top-level whole number of a JSON object, as written: a
 * nanosecond count passes 2^53, which `JSON.parse` would round. Nested keys
 * of the same name (each piece's `startNs`) are not it. Null when absent.
 */
export function topLevelDigits(json: string, key: string): string | null {
  let depth = 0;
  for (let at = 0; at < json.length; at++) {
    const char = json[at];
    if (char === '"') {
      // A string: a key at depth 1 followed by `:` is a candidate.
      let end = at + 1;
      while (end < json.length && json[end] !== '"') end += json[end] === "\\" ? 2 : 1;
      const text = json.slice(at + 1, end);
      at = end;
      if (depth !== 1 || text !== key) continue;
      const value = /^\s*:\s*(\d+)/u.exec(json.slice(end + 1, end + 40));
      if (value !== null) return value[1] ?? null;
    } else if (char === "{" || char === "[") depth += 1;
    else if (char === "}" || char === "]") depth -= 1;
  }
  return null;
}

/**
 * A record's start and end in µs on the continuous clock, as the helper says
 * them (`AnnotateTime`): its own `startNs` and `endNs`, read from their digits.
 */
export function recordSpanUs(record: string): { startUs: number; endUs: number } | null {
  const startNs = topLevelDigits(record, "startNs");
  const endNs = topLevelDigits(record, "endNs");
  if (startNs === null || endNs === null) return null;
  const end = BigInt(endNs);
  return {
    startUs: Number(BigInt(startNs) / 1_000n),
    endUs: Number(end / 1_000n + (end % 1_000n === 0n ? 0n : 1n)),
  };
}

/** A call's folder, as the helper names it: `call-42-2026-12-16T12-00-00`, and its episode. */
export function callFolderEpisode(name: string): number | null {
  const id = /^call-([1-9]\d{0,15})-/u.exec(name)?.[1];
  return id === undefined ? null : Number(id);
}

/** When a call's folder was made, in wall time (the helper names it in local time); null if unreadable. */
export function callFolderWallMs(name: string): number | null {
  const parts = /-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})$/u.exec(name);
  if (parts === null) return null;
  const [year, month, day, hour, minute, second] = parts.slice(1).map(Number);
  if ([year, month, day, hour, minute, second].some((value) => value === undefined)) return null;
  return new Date(
    year ?? 0,
    (month ?? 1) - 1,
    day ?? 1,
    hour ?? 0,
    minute ?? 0,
    second ?? 0,
  ).getTime();
}

/**
 * A call's finished revisions, the latest first: its record and its folder
 * with its manifest (written last) all there. A revision half written (its
 * record, no manifest yet) is none: the one before it is taken.
 */
export async function finishedRevisions(folder: string): Promise<string[]> {
  const names = await readdir(folder).catch((): string[] => []);
  const candidates = names
    .filter((name) => /^annotation-\d{3}(-r\d+)?\.json$/u.test(name))
    .map((name) => name.replace(/\.json$/u, ""))
    .filter((name) => names.includes(name))
    // The latest annotation first (`annotation-002` begun after a forget), then its latest revision.
    .toSorted(
      (a, b) =>
        b.slice(0, "annotation-000".length).localeCompare(a.slice(0, "annotation-000".length)) ||
        recordRevision(`{"name":"${b}.json"}`) - recordRevision(`{"name":"${a}.json"}`),
    );
  const done: string[] = [];
  for (const name of candidates) {
    if ((await stat(join(folder, name, "annotation.json")).catch(() => null)) !== null)
      done.push(name);
  }
  return done;
}

/** Beside a call's pieces, which annotations they are of (name, start), never removed before the call. */
const CALL_START_MARK = ".annotation-start";

/** How long a call's folder must have rested before the sweep takes it: a helper finishing goes first. */
const SWEEP_REST_MS = 5 * 60 * 1_000;
/** How long after the capture helper connects the sweep waits: Sondine's start goes first. */
const SWEEP_DELAY_MS = 10_000;
/**
 * The sweep again, once what was too fresh at the first has rested (5 min) and a margin; and as
 * long after a recorded call ends.
 */
const SWEEP_AGAIN_MS = SWEEP_REST_MS + 60_000;

/** The latest change in a folder, its files and theirs one level down; 0 when unreadable. */
async function lastTouchedMs(path: string): Promise<number> {
  let latest = 0;
  const look = async (at: string, depth: number) => {
    const info = await stat(at).catch(() => null);
    if (info === null) return;
    latest = Math.max(latest, info.mtimeMs);
    if (!info.isDirectory() || depth > 1) return;
    for (const name of await readdir(at).catch((): string[] => []))
      await look(join(at, name), depth + 1);
  };
  await look(path, 0);
  return latest;
}

/**
 * What a helper left in `annotations/` (ADR 065): a call whose last revision never reached core
 * (the app quit or was updated during the call, the Mac went off, the helper crashed or was
 * killed, core was down when it finished). Each such call's latest finished revision is adopted
 * as its last (`adopt`, core's `finished`), then its folder goes, whatever it still holds; a
 * folder with nothing to adopt goes too, as do a crash's `rework-`/`zoom-` copies. Never the
 * call being recorded (`current`), nor a folder touched in the last 5 minutes (a helper
 * finishing its call's last revision).
 */
export async function sweepCallFolders(
  root: string,
  current: number | null,
  nowMs: number,
  adopt: AnnotationsService["finished"],
): Promise<{ adopted: number; removed: number }> {
  const names = await readdir(root).catch((): string[] => []);
  let adopted = 0;
  let removed = 0;
  for (const name of names) {
    const path = join(root, name);
    const episodeId = callFolderEpisode(name);
    const copy = /^(rework|zoom)-/u.test(name);
    // A crash's copy goes whatever is recorded (it may hold words); never the call under way.
    if ((episodeId === null && !copy) || (episodeId !== null && episodeId === current)) continue;
    if ((await lastTouchedMs(path)) > nowMs - SWEEP_REST_MS) continue;
    if (episodeId !== null) {
      const revision = (await finishedRevisions(path))[0] ?? null;
      const record =
        revision === null
          ? ""
          : await readFile(join(path, `${revision}.json`), "utf8").catch(() => "");
      const span = recordSpanUs(record);
      if (revision !== null && span !== null) {
        try {
          await adopt(
            { annotation: `${name}/${revision}`, episodeId, ...span, final: true },
            callFolderWallMs(name) ?? undefined,
          );
          adopted += 1;
        } catch (error) {
          log.warn("annotation.sweep-failed", {
            error: error instanceof Error ? error.name : "unknown",
          });
        }
      }
    }
    await rm(path, { recursive: true, force: true });
    removed += 1;
  }
  return { adopted, removed };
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
    /** Calls' folders left behind are swept at start, and after each recorded call (set below). */
    let swept = false;
    let sweepWhenKnown: (() => void) | null = null;
    let sweepAfterCall: (() => void) | null = null;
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
          const before = recorded;
          recorded = status.listening.call?.episodeId ?? null;
          followCall();
          if (status.listening.effective !== "unknown") sweepWhenKnown?.();
          if (before !== null && before !== recorded) sweepAfterCall?.();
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

    /** Removes a revision's folder and record, and, at the last, the call's film. */
    const cleanUp = async (folder: string, record: string, pieces: readonly string[]) => {
      await rm(folder, { recursive: true, force: true });
      await rm(record, { force: true });
      for (const piece of pieces) await rm(piece, { force: true });
      // The call's folder stays while its call goes on (its mark in it); it goes with the
      // call's last revision, or the sweep.
    };

    /**
     * The annotations a call's folder held, from its mark: one line each, its name and its
     * start on the continuous clock (written at each adoption, kept to the call's end, so a
     * core restarted during the call still finds them).
     */
    const marksOf = async (call: string) =>
      (await readFile(join(call, CALL_START_MARK), "utf8").catch(() => ""))
        .split("\n")
        .flatMap((line) => {
          const [name, start] = line.trim().split(" ");
          return name !== undefined && /^annotation-\d{3}$/u.test(name) && start !== undefined
            ? [{ name, startUs: Number(start) }]
            : [];
        });

    /** Adds this annotation's line to its call's mark, once. Never stops an adoption: a full disk retries at the next revision. */
    const markCall = async (call: string, name: string, startUs: number) => {
      try {
        const marks = await marksOf(call);
        if (marks.some((mark) => mark.name === name && mark.startUs === startUs)) return;
        await appendFile(join(call, CALL_START_MARK), `${name} ${startUs}\n`, { mode: 0o600 });
      } catch (error) {
        log.warn("annotation.mark-failed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    };

    /**
     * A call's annotation forgotten (its stretch erased, its removed card past any ⌘Z): its
     * film goes from the helper's folder at once, its pieces and revisions only (a next
     * annotation of the same call, begun afresh under another name, stays), its call still
     * going or not (later revisions are refused as forgotten).
     */
    const removeForgottenFilm = async (startUs: number) => {
      let removed = 0;
      for (const folder of await readdir(root).catch((): string[] => [])) {
        if (callFolderEpisode(folder) === null) continue;
        const call = join(root, folder);
        const inside = await readdir(call).catch((): string[] => []);
        const names = new Set<string>();
        // Its mark, this core's memory, or a record of it still there.
        for (const mark of await marksOf(call)) if (mark.startUs === startUs) names.add(mark.name);
        for (const known of callOfStart.get(startUs) ?? []) {
          if (known.callKey === folder) names.add(known.name);
        }
        for (const file of inside.filter((entry) =>
          /^annotation-\d{3}(-r\d+)?\.json$/u.test(entry),
        )) {
          const span = recordSpanUs(await readFile(join(call, file), "utf8").catch(() => ""));
          if (span?.startUs === startUs) names.add(file.slice(0, "annotation-000".length));
        }
        for (const name of names) {
          for (const file of inside) {
            if (
              file === name ||
              new RegExp(`^${name}(-[rm]\\d+)?(\\.json|\\.mp4)?$`, "u").test(file)
            ) {
              await rm(join(call, file), { recursive: true, force: true });
              removed += 1;
            }
          }
        }
      }
      callOfStart.delete(startUs);
      if (removed > 0) log.info("annotation.forgotten-film", { removed });
    };
    /**
     * Never throws: a folder the helper writes meanwhile (ENOTEMPTY) is tried again 3 s later,
     * then by the call's last revision (refused as forgotten) or the sweep.
     */
    const forgetFilm = (startUs: number) => {
      // The helper drops what it holds of it, and films nothing more into it (one of another
      // start of the Mac starting at the same microsecond: negligible).
      main.post({ type: "annotate-forget", startUs });
      void removeForgottenFilm(startUs).catch(() => {
        setTimeout(() => {
          void removeForgottenFilm(startUs).catch((error: unknown) =>
            log.warn("annotation.forgotten-film-failed", {
              error: error instanceof Error ? error.name : "unknown",
            }),
          );
        }, 3_000).unref();
      });
    };
    /** The helper's call folder and annotation name of each one this core adopted, by its start. */
    const callOfStart = new Map<number, { callKey: string; name: string }[]>();
    const stopForgotten = onCallAnnotationForgotten(forgetFilm);
    yield* Effect.addFinalizer(() => Effect.sync(stopForgotten));

    const forgetRemoved: AnnotationsService["forgetRemoved"] = (held) => {
      const gone = removedAnnotationsOutside(db, held);
      if (gone.length === 0) return 0;
      forgetContextItems(db, gone);
      void store.collect();
      log.info("annotation.removed-for-good", { items: gone.length });
      return gone.length;
    };
    // At start no ⌘Z holds anything: a card removed in an earlier session goes for good.
    forgetRemoved(new Set());
    // Annotations made before their wall start was kept read it once (the eighth review); never
    // a reason for the layer not to start.
    try {
      fillAnnotationWallStarts(db);
    } catch (error) {
      log.warn("annotation.wall-fill-failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }

    /** A call's folder and all it holds. */
    const removeCall = async (callKey: string) => {
      const folder = within(root, root, callKey);
      if (folder !== null) await rm(folder, { recursive: true, force: true });
    };

    /**
     * Each call's revisions and its keyframes made again, one after the other: two at once
     * would make two cards, or older keyframes over newer ones.
     */
    const callQueues = new Map<string, Promise<void>>();
    /** The call each card grows from, while core runs: its keyframes are made again in its turn. */
    const callOfItem = new Map<number, string>();
    const inCallQueue = <T>(callKey: string, work: () => Promise<T>): Promise<T> => {
      const before = callQueues.get(callKey) ?? Promise.resolve();
      const next = before.then(work);
      const settled = next.then(
        () => undefined,
        () => undefined,
      );
      callQueues.set(callKey, settled);
      void settled.then(() => {
        if (callQueues.get(callKey) === settled) callQueues.delete(callKey);
      });
      return next;
    };

    const finished: AnnotationsService["finished"] = (input, aroundWallMs = Date.now()) => {
      const callKey = input.annotation.split("/")[0] ?? input.annotation;
      return inCallQueue(callKey, async () => {
        try {
          await adopt(input, callKey, aroundWallMs);
        } finally {
          // The last revision: what the call's folder still holds (a capture thrown away, an
          // older revision) is nobody's now.
          if (input.final) await removeCall(callKey);
        }
      });
    };

    const adopt = async (
      input: Parameters<AnnotationsService["finished"]>[0],
      callKey: string,
      aroundWallMs: number,
    ): Promise<void> => {
      // Its annotation's name (`annotation-002`), whatever its revision (`-r03`).
      const name = basename(input.annotation).replace(/-r\d+$/u, "");
      open.delete(`${callKey}/${name}`);
      demand();
      const folder = within(root, root, input.annotation);
      if (folder === null) throw new Error("annotation outside its folder");
      const call = dirname(folder);
      const recordPath = `${folder}.json`;
      // The call's card, found in the database by its start (core may have restarted during the
      // call, its conversation regrouped), shown or removed (✕ hides it: it grows all the same,
      // ⌘Z shows it as it is then). None once forgotten: no revision makes it again, and what
      // one wrote goes, before anything of it is read.
      const itemId = callAnnotationOf(db, input.episodeId, input.startUs) ?? undefined;
      const forgotten = itemId === undefined && callAnnotationForgotten(db, input.startUs);
      if (forgotten) {
        await cleanUp(folder, recordPath, []);
        forgetFilm(input.startUs);
        log.info("annotation.forgotten-revision", { episodeId: input.episodeId });
        return;
      }
      const record = await readFile(recordPath, "utf8").catch(async (error: unknown) => {
        // Gone meanwhile (forgotten, its record removed while it finished): its folder goes too.
        await cleanUp(folder, recordPath, []);
        throw error;
      });
      const row = itemId === undefined ? null : annotationOf(db, itemId);
      if (itemId !== undefined) callOfItem.set(itemId, callKey);
      const others = (callOfStart.get(input.startUs) ?? []).filter(
        (known) => known.callKey !== callKey || known.name !== name,
      );
      callOfStart.set(input.startUs, [...others, { callKey, name }]);
      // The call's mark: which annotation its folder holds, for a forgetting to find it later.
      await markCall(call, name, input.startUs);
      if (row !== null && recordRevision(record) <= recordRevision(row.record)) {
        await cleanUp(folder, recordPath, []);
        log.info("annotation.stale-revision", {
          episodeId: input.episodeId,
          revision: recordRevision(record),
        });
        return;
      }
      const manifestJson = await readFile(join(folder, "annotation.json"), "utf8");
      const manifest = manifestOf(manifestJson);
      // The pieces it holds already are not taken again (each would be hashed whole); a film
      // that went (a private zone, its 7 days) takes no piece more.
      const filmGone = row !== null && row.filmExpiredAtMs !== null;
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
          if (source.role === "film" && (filmGone || held.has(source.name))) continue;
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
        const grown: { outcome: ReturnType<typeof growAnnotation> } = { outcome: "gone" };
        await store.commit(prepared, () => {
          grown.outcome = growAnnotation(db, {
            itemId,
            endUs: input.endUs,
            manifest: manifestJson,
            record,
            files,
          });
          return grown.outcome === "grown"
            ? { ok: true as const, itemIds: [itemId] }
            : { ok: false as const };
        });
        if (grown.outcome !== "grown") {
          log.info(
            grown.outcome === "stale" ? "annotation.stale-revision" : `annotation.${grown.outcome}`,
            {
              episodeId: input.episodeId,
            },
          );
        }
      } else {
        // The call's microphone track, near the call's wall time (now, or its folder's time for
        // one adopted later): in an episode merged across a restart of the Mac, never the other
        // start's track, whose continuous clock holds the same values.
        const callRun = callTrackRunOf(db, input.episodeId, input.startUs, aroundWallMs);
        const anchor =
          callRun === null
            ? null
            : planAnnotationAnchor(db, {
                episodeId: input.episodeId,
                startUs: input.startUs,
                endUs: input.endUs,
                trackRunId: callRun,
              });
        // Its wall start, kept once and for all: what a deleted stretch is compared with.
        const wallStartMs = callRun === null ? null : wallAtContinuous(db, callRun, input.startUs);
        // Its name in the window; the marks' sentences stay in its manifest, for agents. A first
        // revision over a stretch already erased is forgotten, never a card: checked as it is
        // written.
        const written = await store.commit(prepared, () => {
          if (anchor === null) return { ok: false as const };
          if (
            annotationWallForgotten(
              db,
              { startUs: input.startUs, wallStartMs },
              input.endUs,
              input.episodeId,
            )
          ) {
            forgetCallAnnotation(db, input.startUs, Date.now());
            return { ok: false as const };
          }
          return addContextItems(db, {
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
                  wallStartMs,
                },
              },
            ],
          });
        });
        added = written.ok;
        const id = written.ok ? written.itemIds[0] : undefined;
        if (id !== undefined) callOfItem.set(id, callKey);
      }
      await cleanUp(folder, recordPath, input.final ? pieces : []);
      log.info("annotation.adopted", {
        episodeId: input.episodeId,
        added,
        grown: itemId !== undefined,
        final: input.final,
        files: files.length,
        keyframes: manifest.keyframes.length,
      });
    };

    // Read through the call's track, near the call's wall time (now when the helper asks while
    // its call runs; the annotation's own wall start for keyframes made again or a zoom):
    // another track of the episode comes to its clock through wall time.
    const wordsAround = (
      input: Parameters<AnnotationsService["words"]>[0],
      aroundWallMs: number,
    ) => {
      const callRun = callTrackRunOf(db, input.episodeId, input.fromUs, aroundWallMs);
      return annotationWords(db, {
        ...input,
        live: live.segments(input.episodeId),
        ...(callRun === null ? {} : { callTrackRunId: callRun }),
      });
    };
    const words: AnnotationsService["words"] = (input) => wordsAround(input, Date.now());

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
        const said = wordsAround(
          { episodeId, fromUs: row.startUs, toUs: row.endUs },
          row.wallStartMs ?? Date.now(),
        );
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
    /** In its call's turn when it grows from a call this core heard of, so no revision crosses it. */
    const rework = (itemId: number, episodeId: number) => {
      const callKey = callOfItem.get(itemId);
      return callKey === undefined
        ? reworkNow(itemId, episodeId)
        : inCallQueue(callKey, () => reworkNow(itemId, episodeId));
    };

    const reworkNow = async (itemId: number, episodeId: number) => {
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
          // Only over the revision it was made from: a newer one keeps its own keyframes.
          replaceAnnotationKeyframes(db, {
            itemId,
            manifest: manifestJson,
            files,
            record: row.record,
          }),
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
        // Seven days after its last moment (a call's annotation is one film, kept whole).
        const timeUp = nowMs >= annotationFilmUpAtMs(row) && !kept;
        if ((audioTaken || timeUp) && expireAnnotationFilm(db, row.itemId, nowMs)) expired += 1;
      }
      if (expired > 0) {
        await store.collect();
        log.info("annotation.films-expired", { films: expired });
      }
      return expired;
    };
    yield* Effect.promise(expireFilms);

    // At start, once the capture helper says what is recorded (the call under way is known),
    // and settled a little: Sondine's start goes first. The call is read again then.
    let sweepTimer: ReturnType<typeof setTimeout> | null = null;
    let sweepAgain: ReturnType<typeof setTimeout> | null = null;
    let afterCall: ReturnType<typeof setTimeout> | null = null;
    const sweepOnce = () => {
      void sweepCallFolders(root, recorded, Date.now(), finished).then((done) => {
        if (done.removed > 0) log.info("annotation.swept", done);
      });
    };
    const sweep = () => {
      sweepOnce();
      // Once more when what was too fresh has rested (a relaunch after an update, a quit and
      // reopen): it would otherwise wait for the next launch.
      sweepAgain ??= setTimeout(sweep, SWEEP_AGAIN_MS);
    };
    // A call that ended without a last revision (nothing captured, a capture thrown away, a
    // helper that died) leaves its folder: it goes once rested, not at the next launch.
    sweepAfterCall = () => {
      if (afterCall !== null) clearTimeout(afterCall);
      afterCall = setTimeout(() => {
        afterCall = null;
        sweepOnce();
      }, SWEEP_AGAIN_MS);
    };
    sweepWhenKnown = () => {
      if (swept) return;
      swept = true;
      sweepTimer = setTimeout(sweep, SWEEP_DELAY_MS);
    };
    // No capture helper within a minute: no call is recorded, nothing is being filmed.
    const sweepAnyway = setTimeout(() => {
      if (swept) return;
      swept = true;
      sweep();
    }, 60_000);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        clearTimeout(sweepAnyway);
        if (sweepTimer !== null) clearTimeout(sweepTimer);
        if (sweepAgain !== null) clearTimeout(sweepAgain);
        if (afterCall !== null) clearTimeout(afterCall);
        sweepAfterCall = null;
      }),
    );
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
      return {
        enabled,
        screen,
        drawKey,
        fnKey: fn ? await readFnKey() : null,
        zoomScroll: enabled ? await readZoomScroll(drawKey) : false,
      };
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
      forgetRemoved,
      words,
      expireFilms,
      zonesChanged: tellMain,
      forAgent,
    });
  }),
);
