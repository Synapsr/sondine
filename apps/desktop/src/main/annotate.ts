import { spawn, type ChildProcess } from "node:child_process";
import {
  ANNOTATE_LINE_MAX,
  AnnotateCommand,
  AnnotateEvent,
  createJsonLinesDecoder,
  encodeJsonLine,
  type AnnotateTranscript,
} from "@sondine/protocol";
import { ANNOTATE_DEFAULT_DRAW_KEY, ANNOTATE_DEFAULT_SHORTCUT } from "../shared/annotation";
import type { AnnotateTrace } from "./annotate-trace";

/** A word core's live model read, on the continuous clock. */
export interface HeardWord {
  readonly startUs: number;
  readonly endUs: number;
  readonly text: string;
}

// Annotating a call (ADR 065), main's part: while the user has it on and a
// call is recorded, main runs `sondine-annotate serve` (the keys, the film,
// the ink, the finish) and relays between it and core: core's live words on
// the microphone go to the helper, which looks for a pointing phrase. When the
// call's recording ends, main says so: the helper ends the capture, says
// whether a last revision is coming, finishes it, asks for its words and says
// so; main closes its input once that revision came (or none will), and it
// exits. Nothing runs otherwise.

/** What main tells core, through its own oRPC client. */
export interface AnnotateCore {
  started(input: { annotation: string; episodeId: number; startUs: number }): void;
  finished(input: {
    annotation: string;
    episodeId: number;
    startUs: number;
    endUs: number;
    final: boolean;
  }): Promise<void>;
  words(input: { episodeId: number; fromUs: number; toUs: number }): Promise<AnnotateTranscript>;
}

type LogFields = Readonly<Record<string, string | number | boolean | null>>;

export interface AnnotateOptions {
  /** `sondine-annotate`; null when this build has none. */
  readonly binary: string | null;
  /** `<data>/annotations`: where the helper films and finishes. */
  readonly folder: string;
  readonly core: AnnotateCore;
  readonly log: (event: string, fields?: LogFields) => void;
  /** The local trace (`diagnostics/annotate.jsonl`): events and durations, never a word. */
  readonly trace?: AnnotateTrace;
  /** The development app's lab only (`dev:annotate-lab --app`): each call plays the scripted gesture. */
  readonly demo?: boolean;
  readonly spawn?: (binary: string, args: readonly string[]) => ChildProcess;
}

export interface Annotate {
  /** The setting, the apps the film leaves out, and the draw key (null: none), from core. */
  config(input: {
    enabled: boolean;
    excludedBundleIds: readonly string[];
    drawKey: string | null;
  }): void;
  /**
   * The annotation key as the helper reads it (« Control+Alt+Mod+A »), from
   * Settings ▸ Raccourcis; null when the user unbound it.
   */
  shortcut(value: string | null): void;
  /** The recorded call's episode, or null when none is. */
  call(episodeId: number | null): void;
  /** Core's live words on the call's microphone, for the pointing phrases. */
  heard(input: { episodeId: number; words: readonly HeardWord[] }): void;
  /** A call's annotation forgotten (its start): every helper running drops what it holds of it. */
  forget(startUs: number): void;
  pid(): number | null;
  /** Ends it and waits for it to exit and for core to have taken its last revision. */
  stop(): Promise<void>;
  /**
   * `stop`, waited for `limitMs` at most (the quit): true when all was taken.
   * Past the limit the helper is left to finish on its own, never killed: its
   * last revision stays in its call's folder, and core adopts it at its next
   * start.
   */
  stopWithin(limitMs: number): Promise<boolean>;
}

const spawnHelper = (binary: string, args: readonly string[]) =>
  spawn(binary, args, { stdio: ["pipe", "pipe", "ignore"], env: {} });

/** How long a helper whose call ended may take to finish its last annotation. */
const FINISH_GRACE_MS = 30_000;
/**
 * How long a helper whose call ended keeps its input open for its last
 * revision's words; then it is closed (the helper keeps the words it had).
 */
const LAST_REVISION_WAIT_MS = 20_000;

export function createAnnotate(options: AnnotateOptions): Annotate {
  const start = options.spawn ?? spawnHelper;
  const { log, core } = options;
  const trace: AnnotateTrace = options.trace ?? (() => undefined);
  let enabled = false;
  let excluded: readonly string[] = [];
  let shortcut: string | null = ANNOTATE_DEFAULT_SHORTCUT;
  let drawKey: string | null = ANNOTATE_DEFAULT_DRAW_KEY;
  let episodeId: number | null = null;
  /** The helper of the call being recorded. */
  let child: ChildProcess | null = null;
  /** Helpers whose call ended, finishing their last annotation. */
  const finishing = new Set<ChildProcess>();
  /** Revisions handed to core and not taken yet: the quit waits for them. */
  const handing = new Set<Promise<void>>();
  let stopping = false;

  const send = (process: ChildProcess | null, command: AnnotateCommand) => {
    const stdin = process?.stdin;
    if (stdin === undefined || stdin === null || stdin.destroyed) return;
    const encoded = encodeJsonLine(AnnotateCommand, command, { maxLineBytes: ANNOTATE_LINE_MAX });
    if (encoded.ok) stdin.write(encoded.line);
    else log("annotate.bad-command", { kind: encoded.error.kind });
  };

  const sendConfig = (process: ChildProcess | null) =>
    send(process, {
      type: "config",
      folder: options.folder,
      excludedBundleIds: [...excluded],
      shortcut,
      drawKey,
    });

  const handle = (process: ChildProcess, event: AnnotateEvent) => {
    switch (event.type) {
      case "ready":
        log("annotate.ready", { screen: event.screen });
        trace("helper-ready", { screen: event.screen });
        return;
      case "key":
        log("annotate.key", { status: event.status });
        trace("key", { status: event.status });
        return;
      case "trace":
        trace(event.event, { detail: event.detail, ms: event.ms });
        return;
      case "started":
        trace("started");
        core.started({
          annotation: event.annotation,
          episodeId: event.episodeId,
          startUs: event.startUs,
        });
        return;
      case "words-request":
        void core
          .words({ episodeId: event.episodeId, fromUs: event.fromUs, toUs: event.toUs })
          .catch((): AnnotateTranscript => ({ segments: [], words: [], estimated: false }))
          .then((transcript) =>
            send(process, { type: "words", request: event.request, transcript }),
          );
        return;
      case "finished":
        trace("finished", {
          ms: Math.round((event.endUs - event.startUs) / 1_000),
          final: event.final,
        });
        {
          const handed = core
            .finished({
              annotation: event.annotation,
              episodeId: event.episodeId,
              startUs: event.startUs,
              endUs: event.endUs,
              final: event.final,
            })
            .catch(() => undefined);
          handing.add(handed);
          void handed.then(() => handing.delete(handed));
        }
        // The last revision is in: nothing more to ask, the helper may go.
        if (event.final && finishing.has(process)) process.stdin?.end();
        return;
      case "last-revision":
        trace("last-revision", { coming: event.coming });
        // None coming: nothing more to ask, the helper may go.
        if (!event.coming && finishing.has(process)) process.stdin?.end();
        return;
      case "failed":
        log("annotate.failed", { reason: event.reason });
        trace("failed", { reason: event.reason });
        return;
    }
  };

  const launch = () => {
    if (options.binary === null || child !== null || stopping || !enabled || episodeId === null)
      return;
    let process: ChildProcess;
    try {
      process = start(options.binary, options.demo === true ? ["serve", "--demo"] : ["serve"]);
    } catch {
      log("annotate.spawn-error");
      return;
    }
    child = process;
    trace("helper-start", { pid: process.pid ?? null });
    const events = createJsonLinesDecoder(AnnotateEvent, { maxLineBytes: ANNOTATE_LINE_MAX });
    process.stdout?.on("data", (chunk: Buffer) => {
      for (const result of events.push(chunk)) {
        if (result.ok) handle(process, result.value);
        else log("annotate.bad-event", { kind: result.error.kind });
      }
    });
    process.stdin?.on("error", () => undefined);
    process.on("error", () => log("annotate.process-error"));
    process.on("exit", (code, signal) => {
      if (child === process) child = null;
      finishing.delete(process);
      log("annotate.exit", { code, signal });
      trace("helper-exit", { code, signal });
    });
    sendConfig(process);
    send(process, { type: "call", episodeId });
  };

  /**
   * Ends the current helper's call: it finishes what it filmed, then exits.
   * Its input stays open for its last revision's words, until that revision
   * comes or the helper says none will (`last-revision`), at most
   * `LAST_REVISION_WAIT_MS`.
   */
  const release = () => {
    const process = child;
    if (process === null) return;
    child = null;
    finishing.add(process);
    send(process, { type: "call", episodeId: null });
    const closer = setTimeout(() => process.stdin?.end(), LAST_REVISION_WAIT_MS);
    closer.unref();
    const killer = setTimeout(
      () => process.kill("SIGKILL"),
      LAST_REVISION_WAIT_MS + FINISH_GRACE_MS,
    );
    killer.unref();
    process.once("exit", () => {
      clearTimeout(closer);
      clearTimeout(killer);
    });
  };

  return {
    config(input) {
      const changed =
        JSON.stringify(input.excludedBundleIds) !== JSON.stringify(excluded) ||
        input.drawKey !== drawKey;
      enabled = input.enabled;
      excluded = [...input.excludedBundleIds];
      drawKey = input.drawKey;
      if (!enabled) release();
      else if (child === null) launch();
      else if (changed) sendConfig(child);
    },
    shortcut(value) {
      if (value === shortcut) return;
      shortcut = value;
      sendConfig(child);
    },

    call(next) {
      if (next === episodeId) return;
      episodeId = next;
      // Another call, or none: the last one's helper finishes on its own.
      release();
      launch();
    },
    heard(input) {
      // Only the call the helper films: a late word of another call stays out.
      if (input.episodeId !== episodeId || input.words.length === 0) return;
      trace("heard", { words: input.words.length });
      send(child, { type: "heard", words: [...input.words] });
    },
    forget(startUs) {
      // The helper filming the call, and those finishing theirs: whichever holds it drops it.
      for (const process of [child, ...finishing]) send(process, { type: "forget", startUs });
    },
    pid: () => child?.pid ?? null,
    stop() {
      stopping = true;
      release();
      const all = [...finishing];
      return (
        Promise.all(
          all.map(
            (process) =>
              new Promise<void>((resolve) => {
                if (process.exitCode !== null || process.signalCode !== null) return resolve();
                process.once("exit", () => resolve());
              }),
          ),
        )
          // Then core takes what they said last.
          .then(() => Promise.all(handing))
          .then(() => undefined)
      );
    },
    stopWithin(limitMs) {
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), limitMs);
        void this.stop().then(() => {
          clearTimeout(timer);
          resolve(true);
        });
      });
    },
  };
}
