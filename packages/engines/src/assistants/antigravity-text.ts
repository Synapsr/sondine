import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  EngineManifest,
  EngineState,
  GenerateOptions,
  TextCapabilities,
  TextEngine,
  TextRequest,
  TextResult,
} from "../contract.ts";
import { EngineError } from "../contract.ts";
import { CLAUDE_TEXT_RESOURCES } from "./claude-text.ts";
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

// The journal on the user's Google subscription, through Antigravity's CLI
// (ADR 063): one `agy` print-mode run per request, confined
// (`antigravityConfinement`), behind the pass's gate, which lets no request
// through that offers the model a tool beyond `finish` and `manage_task`
// (`ANTIGRAVITY_JOURNAL_TOOLS`). The request's instructions are the prompt of
// an agent of the run's own (`--agent`), declared with `finish` alone and
// without Antigravity's own prompt (`excludeDefaultComponents`); its schema
// is the answer's (`--json-schema`, a file in the run's folder), which the
// model gives as `finish`'s arguments; what the model works on is the one
// message, on stdin (`--input-format stream-json`), never an argument, and
// never read as a command (`--disable-slash-commands`). The model may only
// think and answer: another tool, a sub-agent, another agent than the
// run's, or an event not known stops the request.

/** A request longer than this is stopped. */
const REQUEST_DEADLINE_MS = 5 * 60_000;

/** The run's agent, in its home's `.gemini/config/agents`. */
export const ANTIGRAVITY_JOURNAL_AGENT = "sondine-journal";

/** The schema's file, in the folder the CLI runs in: removed with it. */
export const ANTIGRAVITY_SCHEMA_FILE = "output-schema.json";

/**
 * The tools the journal's requests may declare (measured, 1.5.16): `finish`,
 * the CLI's own way to hand back the answer, whose parameters are the
 * schema (`--json-schema` asks for it: without it the CLI asks the model
 * again and again); and `manage_task`, which Antigravity adds to every agent
 * and which acts on background tasks alone, none of which can exist without
 * a tool to start one. The gate refuses any request that offers another.
 */
export const ANTIGRAVITY_JOURNAL_TOOLS: ReadonlySet<string> = new Set(["finish", "manage_task"]);

/** What `agy --output-format stream-json` may say, and nothing else. */
const KNOWN_EVENTS = new Set(["init", "step_update", "result"]);
/** The only steps a request may have: the message, the answer, a checkpoint, and `finish`. */
const ALLOWED_STEPS = new Set(["user_input", "agent_response", "checkpoint", "finish"]);

export const ANTIGRAVITY_TEXT_CAPABILITIES: TextCapabilities = {
  languages: ["fr", "en"],
  contextTokens: 200_000,
  maxOutputTokens: 32_000,
  schemaConstrained: true,
  locality: "provider",
};

export interface AntigravityTextEngineOptions {
  /** The `agy` executable and the environment to start it with (ADR 027's locator). */
  readonly locate: () => Promise<{ readonly executable: string | null; readonly env: Environment }>;
  /** A model id as `agy models` lists it (`gemini-4-neon-high`): each carries its effort. */
  readonly model: string;
  /** An empty private folder to run in, unconfined: never Sondine's container. */
  readonly workDirectory: string;
  readonly requestDeadlineMs?: number;
  /** How the CLI runs confined (ADR 063, behind the pass's gate); unconfined when absent. */
  readonly confine?: Confine;
  /** Each request's steps, counted by type (never their text). */
  readonly log?: (event: string, fields: Record<string, number>) => void;
}

/** The run's agent: `finish` alone, none of Antigravity's own prompt, the request's instructions. */
export function antigravityAgent(system: string): string {
  return [
    "---",
    `name: ${ANTIGRAVITY_JOURNAL_AGENT}`,
    "description: Writes Sondine's journal from the text it is given.",
    "tools: [finish]",
    "excludeDefaultComponents: true",
    "mainAgent: true",
    "subagent: false",
    "---",
    "",
    system,
    "",
  ].join("\n");
}

export function antigravityTextArguments(
  options: Pick<AntigravityTextEngineOptions, "model">,
): string[] {
  return [
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--disable-slash-commands",
    "--agent",
    ANTIGRAVITY_JOURNAL_AGENT,
    "--model",
    options.model,
    "--json-schema",
    ANTIGRAVITY_SCHEMA_FILE,
  ];
}

/** The one message, as `--input-format stream-json` takes it. */
export function antigravityMessage(text: string): string {
  return `${JSON.stringify({ event: "user", message: { content: text } })}\n`;
}

/** A fixed reason for a failure the CLI reported: never its words, which may quote what was sent. */
function failureReason(message: string): string {
  if (/log(ged)? ?in|authenticat|token|eligib/i.test(message)) return "sign-in";
  if (/\b429\b|rate limit|quota|RESOURCE_EXHAUSTED|credits/i.test(message)) return "limit";
  if (/\b403\b/u.test(message)) return "refused";
  if (/model .* not recognized|invalid model/i.test(message)) return "model";
  if (/agent .*not found/i.test(message)) return "agent";
  if (/timeout|timed out|DEADLINE/i.test(message)) return "timeout";
  if (/\b50[0-9]\b|UNAVAILABLE|transport/i.test(message)) return "unavailable";
  return "turn-failed";
}

/** A kind as the CLI names it, kept to a short word: never more than a name. */
const kindOf = (what: string) => what.replace(/[^a-z0-9_. ]/giu, "?").slice(0, 60);

const isAborted = (signal: AbortSignal | undefined) => signal?.aborted === true;
const number = (value: unknown, key: string) => field.number(value, key) ?? 0;

/** An answer that holds the schema's required fields at the top, an object. */
function answers(output: unknown, schema: unknown): boolean {
  if (output === null || typeof output !== "object" || Array.isArray(output)) return false;
  const required = field.array(schema, "required");
  return required.every((key) => typeof key === "string" && key in output);
}

export function createAntigravityTextEngine(options: AntigravityTextEngineOptions): TextEngine {
  const manifest: EngineManifest = {
    id: `antigravity-${options.model}-journal`,
    version: "1",
    runtime: "antigravity-cli",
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
      throw new EngineError("load_failed", "agy is not installed", { reason: "missing" });
    }
    const startedAt = performance.now();
    // Unconfined (tests), a new folder of the engine's, which is the CLI's home too.
    const own =
      options.confine === undefined
        ? mkdtempSync(join(options.workDirectory, `agy-${randomUUID().slice(0, 8)}-`))
        : null;
    const command = await (options.confine ?? unconfined)({
      executable,
      args: antigravityTextArguments(options),
      workDirectory: options.workDirectory,
      env: own === null ? env : { ...env, HOME: own },
    });
    const folder = command.cwd ?? own!;
    const home = command.env["HOME"] ?? folder;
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
      const agents = join(home, ".gemini", "config", "agents");
      mkdirSync(agents, { recursive: true, mode: 0o700 });
      writeFileSync(
        join(agents, `${ANTIGRAVITY_JOURNAL_AGENT}.md`),
        antigravityAgent(request.system),
        {
          mode: 0o600,
          flag: "wx",
        },
      );
      writeFileSync(join(folder, ANTIGRAVITY_SCHEMA_FILE), JSON.stringify(request.schema), {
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
      const outcome = await new Promise<{ output: unknown; usage: unknown }>((resolve, reject) => {
        const steps: Record<string, number> = {};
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
        // The tripwire, failing closed: the message names the kind alone, never content.
        const trip = (what: string) =>
          fail(
            new EngineError("rejected", `agy went beyond the request (${kindOf(what)})`, {
              reason: "tool",
            }),
          );
        readJsonLines(
          child.stdout,
          (message) => {
            const type = field.string(message, "event") ?? "";
            if (!KNOWN_EVENTS.has(type)) return trip(`event ${type}`);
            if (type === "init") {
              // Another agent than the run's (not found, fallen back to the default): stopped.
              const agent = field.string(field.object(message, "init"), "agent");
              if (agent !== ANTIGRAVITY_JOURNAL_AGENT) trip("agent");
              return;
            }
            if (type === "step_update") {
              const step = field.object(message, "step_update");
              const kind = field.string(step, "step_type") ?? "";
              if (!ALLOWED_STEPS.has(kind)) return trip(`step ${kind}`);
              if (field.object(step, "tool_info") !== null) return trip("step tool_info");
              if (field.object(step, "subagent_info") !== null) return trip("step subagent_info");
              if (field.string(step, "state") === "DONE") steps[kind] = (steps[kind] ?? 0) + 1;
              return;
            }
            const result = field.object(message, "result");
            clearTimeout(timer);
            options.log?.("assistants.antigravity-steps", steps);
            if (field.string(result, "status") !== "SUCCESS") {
              return fail(
                new EngineError("rejected", "agy refused the request", {
                  reason: failureReason(field.string(result, "error") ?? ""),
                }),
              );
            }
            let output: unknown = result?.["structured_output"] ?? null;
            if (output === null) {
              try {
                output = JSON.parse(field.string(result, "response") ?? "");
              } catch {
                output = null;
              }
            }
            resolve({ output, usage: field.object(result, "usage") });
          },
          (reason) =>
            fail(new EngineError("protocol", "agy sent a line that is not JSON", { reason })),
        );
        child.on("error", () =>
          fail(new EngineError("load_failed", "agy did not start", { reason: "spawn" })),
        );
        // Once its output is read to the end: a result read first has settled the request.
        child.on("close", () =>
          fail(new EngineError("crashed", "agy ended without an answer", { reason: "exit" })),
        );
        child.stdin.on("error", () =>
          fail(new EngineError("crashed", "agy stopped reading", { reason: "stdin" })),
        );
        // One message, then the input closes: the CLI ends after this turn.
        child.stdin.end(antigravityMessage(request.user));
      });
      if (!answers(outcome.output, request.schema)) {
        throw new EngineError("invalid_output", "agy gave no structured output", {
          reason: stderr() === "" ? "no-output" : "no-output-stderr",
        });
      }
      return {
        requestId: request.id,
        text: JSON.stringify(outcome.output),
        stop: "complete",
        provenance: {
          engineId: manifest.id,
          engineVersion: manifest.version,
          runtime: manifest.runtime,
          adapterClass: manifest.adapterClass,
          // A provider's model has no file here to hash: the model asked for says which.
          modelSha256: "",
          config: { model: options.model },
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
    capabilities: ANTIGRAVITY_TEXT_CAPABILITIES,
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
