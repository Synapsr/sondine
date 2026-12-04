import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  EngineManifest,
  EngineState,
  GenerateOptions,
  TextEngine,
  TextRequest,
  TextResult,
} from "../contract.ts";
import { EngineError } from "../contract.ts";
import { CLAUDE_TEXT_RESOURCES } from "./claude-text.ts";
import { CODEX_LOCKED_ARGUMENTS } from "./codex.ts";
import {
  endProcess,
  field,
  groupSignal,
  readJsonLines,
  startProcess,
  stderrTail,
  unconfined,
  type Confine,
  type Environment,
} from "./processes.ts";
import type { TextCapabilities } from "../contract.ts";

// The journal on the user's ChatGPT subscription, through Codex CLI (ADR
// 063): one `codex exec` per request, locked (`CODEX_LOCKED_ARGUMENTS`), the
// request's instructions as the developer's, its schema as the output's
// (`--output-schema`, a file in the run's folder: 0.171.0 cannot read it
// from a descriptor), and what the model works on as the one message, on
// stdin. Codex may only think and answer: any other item (a command, a
// patch, a tool, a search, or a kind not known) stops the request.

/** A request longer than this is stopped. */
const REQUEST_DEADLINE_MS = 5 * 60_000;

/** The schema's file, in the folder the CLI runs in: removed with it. */
export const CODEX_SCHEMA_FILE = "output-schema.json";

/** What `codex exec --json` may say of a request, and nothing else. */
const KNOWN_EVENTS = new Set([
  "thread.started",
  "turn.started",
  "turn.completed",
  "turn.failed",
  "item.started",
  "item.updated",
  "item.completed",
  "error",
]);
/**
 * The only items a request may have: thinking, the answer, and Codex's own
 * notices (`error`), the one exception (ADR 063). A model whose tools all go
 * through code mode (`tool_mode: "code_mode_only"`, Téo's default) gets
 * one in every request, as the lock turns code mode off and Codex « fails
 * closed »: an `error` item is a notice, not an action. It is counted, by
 * its kind alone; its text is never read, kept or passed on, and it never
 * stands for an answer.
 */
const ALLOWED_ITEMS = new Set(["agent_message", "reasoning", "error"]);

export const CODEX_TEXT_CAPABILITIES: TextCapabilities = {
  languages: ["fr", "en"],
  contextTokens: 200_000,
  maxOutputTokens: 32_000,
  schemaConstrained: true,
  locality: "provider",
};

export interface CodexTextEngineOptions {
  /** The `codex` executable and the environment to start it with (ADR 027's locator). */
  readonly locate: () => Promise<{ readonly executable: string | null; readonly env: Environment }>;
  /** A model id (`gpt-5.5`). */
  readonly model: string;
  /** `low`, `medium`, `high`, or null for the model's default. */
  readonly effort: string | null;
  /** An empty private folder to run in, unconfined: never Sondine's container. */
  readonly workDirectory: string;
  readonly requestDeadlineMs?: number;
  /** How the CLI runs confined (ADR 063); unconfined when absent. */
  readonly confine?: Confine;
  /** Each request's items, counted by kind (never their text). */
  readonly log?: (event: string, fields: Record<string, number>) => void;
  /**
   * Each event as it comes, by its type name alone; for a notice or a failed
   * turn, with its fixed word (`http-400`, `stream`…), never Codex's words.
   */
  readonly onEvent?: (type: string, word?: string) => void;
}

/** An answer that holds the schema's required fields at the top, an object. */
function answers(output: unknown, schema: unknown): boolean {
  if (output === null || typeof output !== "object" || Array.isArray(output)) return false;
  const required = field.array(schema, "required");
  return required.every((key) => typeof key === "string" && key in output);
}

export function codexTextArguments(
  options: Pick<CodexTextEngineOptions, "model" | "effort">,
  request: Pick<TextRequest, "system">,
): string[] {
  return [
    ...CODEX_LOCKED_ARGUMENTS,
    "-m",
    options.model,
    ...(options.effort === null
      ? []
      : ["-c", `model_reasoning_effort=${JSON.stringify(options.effort)}`]),
    // A TOML string: JSON's escapes are TOML's.
    "-c",
    `developer_instructions=${JSON.stringify(request.system)}`,
    "--output-schema",
    CODEX_SCHEMA_FILE,
    // The message, on stdin.
    "-",
  ];
}

/** A fixed reason for a failure Codex reported: never its words, which may quote what was sent. */
function failureReason(message: string): string {
  if (/\b401\b|unauthori[sz]ed|sign(ed)? ?in|log(ged)? ?in|token/i.test(message)) return "sign-in";
  if (/\b429\b|rate limit|usage limit|quota/i.test(message)) return "limit";
  // The TLS handshake: no root it trusts signed the server's certificate.
  if (/certificate|UnknownIssuer|\btls\b|handshake/i.test(message)) return "tls";
  // An HTTP status, as a number alone.
  const status =
    /\bstatus:? (\d{3})\b|\b(\d{3}) (?:Bad Request|Forbidden|Not Found|Internal Server Error|Service Unavailable)/iu.exec(
      message,
    );
  if (status !== null) return `http-${status[1] ?? status[2]}`;
  if (/proxy/i.test(message)) return "proxy";
  if (/stream disconnected|connection (?:reset|closed)|websocket/i.test(message)) return "stream";
  if (/timed? ?out|timeout/i.test(message)) return "timeout";
  // Codex's own words for the rest (codex-rs/protocol/src/error.rs), each a fixed word.
  if (/^Connection failed|error sending request/i.test(message)) return "connection";
  if (/Error while reading the server response/i.test(message)) return "response-read";
  if (/exceeded retry limit/i.test(message)) return "retry-limit";
  if (/at capacity|capacity is unavailable|high demand/i.test(message)) return "capacity";
  if (/Incomplete response returned/i.test(message)) return "incomplete";
  return "turn-failed";
}

/** A kind as Codex names it, kept to a short word: never more than a name. */
const kindOf = (what: string) => what.replace(/[^a-z0-9_. ]/giu, "?").slice(0, 60);

const isAborted = (signal: AbortSignal | undefined) => signal?.aborted === true;
const number = (value: unknown, key: string) => field.number(value, key) ?? 0;

export function createCodexTextEngine(options: CodexTextEngineOptions): TextEngine {
  const manifest: EngineManifest = {
    id: `codex-${options.model}-journal`,
    version: "1",
    runtime: "codex-cli",
    adapterClass: "product",
    stages: ["textgen"],
    artifacts: [],
  };
  let running: ReturnType<typeof startProcess> | null = null;
  /** Bumped by `unload`: a request still finding the CLI then never starts it. */
  let generation = 0;

  const generate = async (
    request: TextRequest,
    generateOptions: GenerateOptions = {},
  ): Promise<TextResult> => {
    const { signal } = generateOptions;
    const cancelled = () => new EngineError("cancelled", `request ${request.id} was cancelled`);
    if (isAborted(signal)) throw cancelled();
    const started = generation;
    const { executable, env } = await options.locate();
    if (isAborted(signal) || started !== generation) throw cancelled();
    if (executable === null) {
      throw new EngineError("load_failed", "codex is not installed", { reason: "missing" });
    }
    const startedAt = performance.now();
    const command = await (options.confine ?? unconfined)({
      executable,
      args: codexTextArguments(options, request),
      workDirectory: options.workDirectory,
      env,
    });
    // Unconfined (tests, the flow lab), a new folder of the engine's for the schema's file.
    const own =
      command.cwd === undefined
        ? mkdtempSync(join(options.workDirectory, `codex-${randomUUID().slice(0, 8)}-`))
        : null;
    const folder = command.cwd ?? own!;
    const cleanUp = () => {
      command.release?.();
      if (own !== null) rmSync(own, { recursive: true, force: true });
    };
    if (isAborted(signal) || started !== generation) {
      cleanUp();
      throw cancelled();
    }
    let child: ReturnType<typeof startProcess>;
    try {
      writeFileSync(join(folder, CODEX_SCHEMA_FILE), JSON.stringify(request.schema), {
        mode: 0o600,
        flag: "wx",
      });
      child = startProcess(command.executable, command.args, { env: command.env, cwd: folder });
    } catch (error) {
      cleanUp();
      throw error;
    }
    running = child;
    command.started?.(groupSignal(child));
    const stderr = stderrTail(child.stderr);
    try {
      const outcome = await new Promise<{ answer: string | null; usage: unknown }>(
        (resolve, reject) => {
          let answer: string | null = null;
          const items: Record<string, number> = {};
          let reported: string | null = null;
          const fail = (error: EngineError) => {
            clearTimeout(timer);
            reject(error);
          };
          const timer = setTimeout(
            () =>
              fail(
                new EngineError("deadline", `request ${request.id} took too long`, {
                  reason: "deadline",
                }),
              ),
            options.requestDeadlineMs ?? REQUEST_DEADLINE_MS,
          );
          signal?.addEventListener("abort", () => fail(cancelled()), { once: true });
          // The tripwire, failing closed: an event or an item of a kind not known stops it.
          // The message names the kind, Codex's own word (a short name, never content).
          const trip = (what: string) =>
            fail(
              new EngineError("rejected", `codex went beyond the request (${kindOf(what)})`, {
                reason: "tool",
              }),
            );
          readJsonLines(
            child.stdout,
            (message) => {
              const type = field.string(message, "type") ?? "";
              const item = field.object(message, "item");
              options.onEvent?.(
                kindOf(
                  type.startsWith("item.") ? `${type} ${field.string(item, "type") ?? ""}` : type,
                ),
                type === "error"
                  ? failureReason(field.string(message, "message") ?? "")
                  : type === "turn.failed"
                    ? failureReason(field.string(field.object(message, "error"), "message") ?? "")
                    : undefined,
              );
              if (!KNOWN_EVENTS.has(type)) return trip(`event ${type}`);
              if (type.startsWith("item.")) {
                const kind = field.string(item, "type") ?? "";
                if (!ALLOWED_ITEMS.has(kind)) return trip(`item ${kind}`);
                if (type === "item.completed") items[kind] = (items[kind] ?? 0) + 1;
                if (type === "item.completed" && kind === "agent_message") {
                  answer = field.string(item, "text");
                }
              } else if (type === "error") {
                // Codex says so while it retries; kept, never repeated.
                reported = failureReason(field.string(message, "message") ?? "");
              } else if (type === "turn.failed") {
                const why = field.string(field.object(message, "error"), "message") ?? "";
                fail(
                  new EngineError("rejected", "codex refused the request", {
                    reason: failureReason(why),
                  }),
                );
              } else if (type === "turn.completed") {
                clearTimeout(timer);
                options.log?.("assistants.codex-items", items);
                resolve({ answer, usage: field.object(message, "usage") });
              }
            },
            (reason) =>
              fail(new EngineError("protocol", "codex sent a line that is not JSON", { reason })),
          );
          child.on("error", () =>
            fail(new EngineError("load_failed", "codex did not start", { reason: "spawn" })),
          );
          child.on("exit", () =>
            fail(
              reported === "sign-in"
                ? new EngineError("rejected", "codex refused the request", { reason: "sign-in" })
                : new EngineError("crashed", "codex ended without an answer", { reason: "exit" }),
            ),
          );
          // A CLI that closed its input (gone, or not) cannot be asked: it failed.
          child.stdin.on("error", () =>
            fail(new EngineError("crashed", "codex stopped reading", { reason: "stdin" })),
          );
          child.stdin.end(request.user);
        },
      );
      let output: unknown = null;
      try {
        output = outcome.answer === null ? null : JSON.parse(outcome.answer);
      } catch {
        output = null;
      }
      // Notices alone never stand for an answer: only the schema's object does.
      if (!answers(output, request.schema)) {
        throw new EngineError("invalid_output", "codex gave no structured output", {
          reason: stderr() === "" ? "no-output" : "no-output-stderr",
        });
      }
      return {
        requestId: request.id,
        text: JSON.stringify(output),
        stop: "complete",
        provenance: {
          engineId: manifest.id,
          engineVersion: manifest.version,
          runtime: manifest.runtime,
          adapterClass: manifest.adapterClass,
          // A provider's model has no file here to hash: the model asked for says which.
          modelSha256: "",
          config: {
            model: options.model,
            ...(options.effort === null ? {} : { effort: options.effort }),
          },
        },
        metrics: {
          promptTokens: number(outcome.usage, "input_tokens"),
          outputTokens: number(outcome.usage, "output_tokens"),
          promptMs: 0,
          generateMs: 0,
          computeMs: Math.round(performance.now() - startedAt),
        },
      };
    } finally {
      running = null;
      await endProcess(child);
      cleanUp();
    }
  };

  return {
    manifest,
    resources: CLAUDE_TEXT_RESOURCES,
    capabilities: CODEX_TEXT_CAPABILITIES,
    state: (): EngineState => (running === null ? "ready" : "busy"),
    pid: () => running?.pid,
    load: async () => ({ loadMs: 0 }),
    unload: async () => {
      generation += 1;
      const child = running;
      if (child !== null) await endProcess(child);
    },
    generate,
  };
}
