import { spawn, type ChildProcess } from "node:child_process";
import {
  DICTATION_LINE_MAX,
  DictationCommand,
  DictationEvent,
  createJsonLinesDecoder,
  encodeJsonLine,
} from "@sondine/protocol";
import type { DictationCancelReason, DictationKeyTraceInput, DictationNative } from "@sondine/api";
import type { DictationToMain } from "../shared/core-messages";
import { dictationKeyLines } from "./dictation-key-lines";

// Sondine's own dictation (ADR 056), main's part: while the user has it on,
// main runs `sondine-dictation` (the key, the paste, the sounds, the capsule)
// and relays between it and core. Core sends no words: main gives the
// translated labels. Closing its stdin makes it exit; one that dies is started
// again, a few times a minute at most.

export interface DictationLabels {
  readonly copied: string;
  readonly secureInput: string;
  readonly error: string;
  readonly nothingHeard: string;
  readonly noMicrophone: string;
  readonly noModel: string;
  /** « Gardée dans Dictées »: the text could not be pasted in time; the dictation is kept there. */
  readonly kept: string;
  /** « 10 min max »: the longest dictation was reached. */
  readonly limit: string;
  /** « Nettoyage »: the text is cleaned before the paste (ADR 064). */
  readonly cleaning: string;
  /** « Brut »: what was said went, the cleanup gave nothing in time or was refused. */
  readonly raw: string;
}

/** What main tells core, through its own oRPC client. */
export interface DictationCore {
  /** `app`: the app in front at the press, by bundle ID; null when none has one. */
  start(id: string, app: string | null): void;
  /** `spoiled`: another key or a click came with the key alone. */
  stop(id: string, spoiled: boolean): void;
  cancel(id: string, reason: DictationCancelReason): void;
  delivered(
    id: string,
    outcome: "pasted" | "copied" | "secure-input" | "refused",
    app: string | null,
  ): void;
  native(native: DictationNative | null): void;
  /** A category the helper said of its key, for core's trace. */
  keyTrace(input: DictationKeyTraceInput): void;
  /** The « Recoller la dernière dictée » chord was pressed. */
  pasteLast(): void;
}

type LogFields = Readonly<Record<string, string | number | boolean | null>>;

export interface DictationOptions {
  /** `sondine-dictation`; null when this build has none. */
  readonly binary: string | null;
  readonly core: DictationCore;
  readonly labels: () => DictationLabels;
  /** Its pid changed (started, gone): the taps leave it out. */
  readonly onPid: (pid: number | null) => void;
  readonly log: (event: string, fields?: LogFields) => void;
  readonly spawn?: (binary: string) => ChildProcess;
  readonly now?: () => number;
}

export interface Dictation {
  /** A message from core. */
  apply(message: DictationToMain): void;
  pid(): number | null;
  /** The user has it on. */
  on(): boolean;
  /** Ends it and waits for it to exit. */
  stop(): Promise<void>;
}

/** The app in front when a text was delivered, once the helper says it. */
function appOf(event: object): string | null {
  const app: unknown = "app" in event ? event.app : null;
  return typeof app === "string" ? app : null;
}

/** Restarts allowed within a minute before giving up until the settings change. */
const RESTARTS_PER_MINUTE = 3;

const spawnHelper = (binary: string) =>
  spawn(binary, [], { stdio: ["pipe", "pipe", "pipe"], env: {} });

export function createDictation(options: DictationOptions): Dictation {
  const start = options.spawn ?? spawnHelper;
  const now = options.now ?? Date.now;
  const { log, core } = options;
  let config: Extract<DictationToMain, { kind: "config" }> | null = null;
  let child: ChildProcess | null = null;
  let stopping = false;
  let restarts: number[] = [];
  let gaveUp = false;
  /** A restart waiting after a crash: dropped when the dictation is turned off or stopped. */
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  /** The dictation the helper said it started and has not ended: cancelled if the helper dies. */
  let recording: string | null = null;
  let native: DictationNative = {
    shortcuts: [],
    pasteLast: null,
    permissions: { accessibility: "unknown", postEvents: "unknown", listenEvents: "unknown" },
  };

  const send = (command: DictationCommand) => {
    const stdin = child?.stdin;
    if (stdin === undefined || stdin === null || stdin.destroyed) return;
    const encoded = encodeJsonLine(DictationCommand, command, { maxLineBytes: DICTATION_LINE_MAX });
    if (encoded.ok) stdin.write(encoded.line);
    else log("dictation.bad-command", { kind: encoded.error.kind });
  };

  const sendConfig = () => {
    if (config === null) return;
    const labels = options.labels();
    send({
      type: "config",
      shortcuts: config.shortcuts,
      mode: config.mode,
      sounds: config.sounds,
      escapeHoldMs: config.escapeHoldMs,
      pasteLast: config.pasteLast,
      labels: { copied: labels.copied, secureInput: labels.secureInput, error: labels.error },
    });
    send({ type: "permissions.check" });
  };

  const handle = (event: DictationEvent) => {
    switch (event.type) {
      case "ready":
        sendConfig();
        return;
      case "shortcut":
        native = { ...native, shortcuts: event.statuses, pasteLast: event.pasteLast };
        core.native(native);
        return;
      case "paste-last":
        core.pasteLast();
        return;
      case "permissions":
        native = {
          ...native,
          permissions: {
            accessibility: event.accessibility,
            postEvents: event.postEvents,
            listenEvents: event.listenEvents,
          },
        };
        core.native(native);
        return;
      case "start":
        recording = event.id;
        core.start(event.id, event.app);
        return;
      case "stop":
        if (recording === event.id) recording = null;
        core.stop(event.id, event.spoiled);
        return;
      case "cancel":
        if (recording === event.id) recording = null;
        core.cancel(event.id, event.reason);
        return;
      case "delivered": {
        const outcome =
          event.outcome === "pasted" ||
          event.outcome === "copied" ||
          event.outcome === "secure-input"
            ? event.outcome
            : event.outcome === "not-allowed"
              ? "copied"
              : "refused";
        core.delivered(event.id, outcome, appOf(event));
        return;
      }
    }
  };

  const launch = () => {
    restartTimer = null;
    // Asked again: the settings may have changed since (turned off, stopped).
    if (options.binary === null || child !== null || gaveUp || stopping) return;
    if (config === null || !config.enabled) return;
    let process: ChildProcess;
    try {
      process = start(options.binary);
    } catch {
      log("dictation.spawn-error");
      return;
    }
    child = process;
    options.onPid(process.pid ?? null);
    const events = createJsonLinesDecoder(DictationEvent, { maxLineBytes: DICTATION_LINE_MAX });
    process.stdout?.on("data", (chunk: Buffer) => {
      for (const result of events.push(chunk)) {
        if (result.ok) handle(result.value);
        else log("dictation.bad-event", { kind: result.error.kind });
      }
    });
    // Its categories only, bounded: never other text (dictation-key-lines.ts).
    const keyLines = dictationKeyLines({ pass: (input) => core.keyTrace(input), now });
    process.stderr?.on("data", (chunk: Buffer) => keyLines.push(chunk));
    process.stdin?.on("error", () => undefined);
    process.on("error", () => log("dictation.process-error"));
    process.on("exit", (code, signal) => {
      if (child === process) child = null;
      options.onPid(null);
      core.native(null);
      log("dictation.exit", { code, signal });
      // Its key and ⎋ went with it: nothing could end that recording any more.
      if (recording !== null) {
        core.cancel(recording, "helper-gone");
        recording = null;
      }
      if (stopping || config === null || !config.enabled) return;
      const at = now();
      restarts = [...restarts.filter((time) => at - time < 60_000), at];
      if (restarts.length > RESTARTS_PER_MINUTE) {
        gaveUp = true;
        log("dictation.gave-up");
        return;
      }
      restartTimer = setTimeout(launch, 1_000);
      restartTimer.unref();
    });
  };

  const close = () => {
    if (restartTimer !== null) clearTimeout(restartTimer);
    restartTimer = null;
    const process = child;
    if (process === null) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const killer = setTimeout(() => process.kill("SIGKILL"), 2_000);
      process.once("exit", () => {
        clearTimeout(killer);
        resolve();
      });
      process.stdin?.end();
    });
  };

  return {
    apply(message) {
      switch (message.kind) {
        case "config": {
          const was = config;
          config = message;
          gaveUp = false;
          if (!message.enabled) {
            void close();
            return;
          }
          if (child === null) launch();
          else if (JSON.stringify(was) !== JSON.stringify(message)) sendConfig();
          return;
        }
        case "indicator":
          send({
            type: "indicator",
            id: message.id,
            phase: message.phase,
            level: message.phase === "recording" ? (message.level ?? null) : null,
            text:
              message.phase === "cleaning"
                ? options.labels().cleaning
                : message.text === undefined || message.text === ""
                  ? null
                  : message.text.slice(-2_000),
          });
          return;
        case "flash": {
          const labels = options.labels();
          const label = {
            "nothing-heard": labels.nothingHeard,
            "no-microphone": labels.noMicrophone,
            "no-model": labels.noModel,
            limit: labels.limit,
            error: labels.error,
            kept: labels.kept,
            raw: labels.raw,
          }[message.flash];
          send({
            type: "flash",
            id: message.id,
            label,
            tone: message.flash === "error" ? "error" : "info",
          });
          return;
        }
        case "deliver":
          if (child === null) {
            core.delivered(message.id, "refused", null);
            return;
          }
          send({ type: "deliver", id: message.id, text: message.text, output: message.output });
          return;
        case "permission":
          send({ type: "permissions.request", which: message.which });
          return;
      }
    },
    pid: () => child?.pid ?? null,
    on: () => config?.enabled === true,
    stop() {
      stopping = true;
      return close();
    },
  };
}
