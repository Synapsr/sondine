import { spawn, type ChildProcess } from "node:child_process";
import {
  ANNOTATE_LINE_MAX,
  AnnotateCommand,
  AnnotateEvent,
  createJsonLinesDecoder,
  encodeJsonLine,
  type AnnotateTranscript,
} from "@sondine/protocol";
import { ANNOTATE_DEFAULT_SHORTCUT } from "../shared/annotation";

// Annotating a call (ADR 065), main's part: while the user has it on and a
// call is recorded, main runs `sondine-annotate serve` (the key, the film,
// the ink, the finish) and relays between it and core. When the call's
// recording ends, main closes its input: the helper ends the annotation,
// finishes what it filmed, says so, and exits. Nothing runs otherwise.

/** What main tells core, through its own oRPC client. */
export interface AnnotateCore {
  started(input: { annotation: string; episodeId: number; startUs: number }): void;
  finished(input: { annotation: string; episodeId: number; startUs: number; endUs: number }): void;
  words(input: { episodeId: number; fromUs: number; toUs: number }): Promise<AnnotateTranscript>;
}

type LogFields = Readonly<Record<string, string | number | boolean | null>>;

export interface AnnotateOptions {
  /** `sondine-annotate`; null when this build has none. */
  readonly binary: string | null;
  /** `<data>/annotations`: where the helper films and finishes. */
  readonly folder: string;
  readonly core: AnnotateCore;
  /** What the helper says it does, for the island (filming, paused…). */
  readonly onState?: (state: AnnotateEvent & { type: "state" }) => void;
  readonly log: (event: string, fields?: LogFields) => void;
  /** The development app's lab only (`dev:annotate-lab --app`): each call plays the scripted gesture. */
  readonly demo?: boolean;
  readonly spawn?: (binary: string, args: readonly string[]) => ChildProcess;
}

export interface Annotate {
  /** The setting and the apps the film leaves out, from core. */
  config(input: { enabled: boolean; excludedBundleIds: readonly string[] }): void;
  /**
   * The annotation key as the helper reads it (« Control+Alt+Mod+A »), from
   * Settings ▸ Raccourcis; null when the user unbound it.
   */
  shortcut(value: string | null): void;
  /** The recorded call's episode, or null when none is. */
  call(episodeId: number | null): void;
  pen(on: boolean): void;
  discard(): void;
  pid(): number | null;
  /** Ends it and waits for it to exit. */
  stop(): Promise<void>;
}

const spawnHelper = (binary: string, args: readonly string[]) =>
  spawn(binary, args, { stdio: ["pipe", "pipe", "ignore"], env: {} });

/** How long a helper whose call ended may take to finish its last annotation. */
const FINISH_GRACE_MS = 30_000;

export function createAnnotate(options: AnnotateOptions): Annotate {
  const start = options.spawn ?? spawnHelper;
  const { log, core } = options;
  let enabled = false;
  let excluded: readonly string[] = [];
  let shortcut: string | null = ANNOTATE_DEFAULT_SHORTCUT;
  let episodeId: number | null = null;
  /** The helper of the call being recorded. */
  let child: ChildProcess | null = null;
  /** Helpers whose call ended, finishing their last annotation. */
  const finishing = new Set<ChildProcess>();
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
    });

  const handle = (process: ChildProcess, event: AnnotateEvent) => {
    switch (event.type) {
      case "ready":
        log("annotate.ready", { screen: event.screen });
        return;
      case "key":
        log("annotate.key", { status: event.status });
        return;
      case "state":
        if (process === child) options.onState?.(event);
        return;
      case "started":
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
        core.finished({
          annotation: event.annotation,
          episodeId: event.episodeId,
          startUs: event.startUs,
          endUs: event.endUs,
        });
        return;
      case "discarded":
        log("annotate.discarded");
        return;
      case "failed":
        log("annotate.failed", { reason: event.reason });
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
    });
    sendConfig(process);
    send(process, { type: "call", episodeId });
  };

  /** Ends the current helper's call: it finishes what it filmed, then exits. */
  const release = () => {
    const process = child;
    if (process === null) return;
    child = null;
    finishing.add(process);
    send(process, { type: "call", episodeId: null });
    process.stdin?.end();
    const killer = setTimeout(() => process.kill("SIGKILL"), FINISH_GRACE_MS);
    killer.unref();
    process.once("exit", () => clearTimeout(killer));
  };

  return {
    config(input) {
      const changed = JSON.stringify(input.excludedBundleIds) !== JSON.stringify(excluded);
      enabled = input.enabled;
      excluded = [...input.excludedBundleIds];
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
    pen: (on) => send(child, { type: "pen", on }),
    discard: () => send(child, { type: "discard" }),
    pid: () => child?.pid ?? null,
    stop() {
      stopping = true;
      release();
      const all = [...finishing];
      return Promise.all(
        all.map(
          (process) =>
            new Promise<void>((resolve) => {
              if (process.exitCode !== null || process.signalCode !== null) return resolve();
              process.once("exit", () => resolve());
            }),
        ),
      ).then(() => undefined);
    },
  };
}
