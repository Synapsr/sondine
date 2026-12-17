import { CODEX_APP_SERVER_ARGUMENTS, codexAppServerEnv } from "./codex.ts";
import type {
  AssistantErrorCode,
  AssistantEvent,
  AssistantFailure,
  AssistantListener,
  AssistantSession,
  AssistantSessionOptions,
} from "./contract.ts";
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

// « Demander » with Codex (ADR 063): `codex app-server`, confined, with
// every tool feature off but code mode, and one MCP server, Sondine's, given
// in the thread's configuration on stdin with its key. A `code_mode_only`
// model reaches an MCP server's tools only from code mode's `exec`: its
// JavaScript has no file, network or process of its own, and its host runs
// in the same confinement (`codeModeHost`). What Codex does is read from its
// items: an answer, its reasoning, and calls to Sondine's tools, from `exec`
// as directly, pass; anything else stops the session (the tripwire): a
// command, a search, another server's tool or another tool of Sondine's, a
// question to the user, an item or a request of a kind not known here. An
// `exec` cell, and `apply_patch` called from it, show no item: they meet a
// read-only sandbox in an empty folder, and the profile.

/** The app server as « Demander » starts it: the renewal's locks, code mode's host on, and `exec`'s locks. */
export const CODEX_ASK_ARGUMENTS: readonly string[] = [
  ...CODEX_APP_SERVER_ARGUMENTS.filter(
    (argument, index, all) =>
      !(argument === "--disable" && all[index + 1] === "code_mode_host") &&
      !(argument === "code_mode_host" && all[index - 1] === "--disable"),
  ),
  // No sub-agents, which a model's metadata asks for whatever `--disable multi_agent` (#112).
  "-c",
  "agents.enabled=false",
  "-c",
  "features.multi_agent_v2.disable_native_tools=true",
  "-c",
  'approval_policy="never"',
  "-c",
  'sandbox_mode="read-only"',
  "-c",
  'web_search="disabled"',
  // On unless said: a tool that asks the user (measured, 0.171.0).
  "-c",
  "tools.experimental_request_user_input.enabled=false",
  // No AGENTS.md of any folder in the instructions.
  "-c",
  "project_doc_max_bytes=0",
];

/** Items a turn may hold: the user's message, the answer, its reasoning, Sondine's tools. */
const ALLOWED_ITEMS: ReadonlySet<string> = new Set([
  "userMessage",
  "agentMessage",
  "reasoning",
  "mcpToolCall",
]);

/** Notifications that carry nothing to act on, nor any action of Codex's. */
const QUIET_NOTIFICATIONS: ReadonlySet<string> = new Set([
  "thread/started",
  "thread/status/changed",
  "thread/tokenUsage/updated",
  "turn/started",
  "turn/moderationMetadata",
  "item/reasoning/summaryPartAdded",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/textDelta",
  "item/mcpToolCall/progress",
  "mcpServer/startupStatus/updated",
  "account/rateLimits/updated",
  "account/updated",
  "configWarning",
  "deprecationNotice",
  "warning",
  "error",
]);

/**
 * Notifications Sondine asks Codex not to send (`optOutNotificationMethods`
 * of `initialize`): the state of remote control, which this run keeps off,
 * said at every start (measured, 0.171.0). Not in the list of what passes.
 */
export const CODEX_ASK_SILENCED: readonly string[] = ["remoteControl/status/changed"];

/** How long a turn that was asked to stop may take before the session is ended. */
const INTERRUPT_GRACE_MS = 5_000;
/** How long the app server may take to start the thread. */
const START_TIMEOUT_MS = 60_000;

/** Codex's word for a failed turn (`codexErrorInfo`): a string, or an object's one key. */
function errorWord(info: unknown): string | null {
  if (typeof info === "string") return info;
  if (typeof info === "object" && info !== null) return Object.keys(info)[0] ?? null;
  return null;
}

function turnFailure(error: unknown): AssistantFailure {
  const word = errorWord(
    typeof error === "object" && error !== null
      ? (error as Record<string, unknown>)["codexErrorInfo"]
      : null,
  );
  const code: AssistantErrorCode =
    word === "unauthorized"
      ? "signed-out"
      : word === "usageLimitExceeded" || word === "rateLimitExceeded"
        ? "usage-limit"
        : word === "contextWindowExceeded"
          ? "context-full"
          : "unavailable";
  const message =
    code === "signed-out"
      ? "Codex is not signed in."
      : code === "usage-limit"
        ? "Codex reached the subscription's limit."
        : code === "context-full"
          ? "This discussion is too long for the model."
          : "Codex could not answer.";
  return { code, message };
}

export interface CodexAskOptions {
  /** The `codex` executable and the environment to start it with; null when it is not installed. */
  readonly locate: () => Promise<{ readonly executable: string | null; readonly env: Environment }>;
  /** How it runs confined (ADR 063); unconfined only in tests. */
  readonly confine?: Confine;
  readonly log?: (event: string, fields: Record<string, string | number | boolean | null>) => void;
  /** For tests: how long the thread may take to start, and a turn asked to stop. */
  readonly startTimeoutMs?: number;
  /** What must hold before the session starts (Sondine's check of its tools); a refusal says why. */
  readonly gate?: (session: AssistantSessionOptions) => Promise<void>;
  readonly interruptGraceMs?: number;
}

/** The thread's configuration: Sondine's server alone, with its key; the model's effort. */
export function codexThreadConfig(session: AssistantSessionOptions): Record<string, unknown> {
  const server = session.tools?.server;
  return {
    ...(session.effort === null ? {} : { model_reasoning_effort: session.effort }),
    ...(server?.kind === "http"
      ? {
          [`mcp_servers.${server.name}`]: {
            url: server.url,
            http_headers: { Authorization: `Bearer ${server.key}` },
            enabled_tools: [...(session.tools?.names ?? [])],
            // Under `approval_policy="never"`, a tool needing approval is refused: these need none.
            default_tools_approval_mode: "approve",
          },
        }
      : {}),
  };
}

/** Opens a « Demander » session with Codex. */
export function openCodexSession(
  options: CodexAskOptions,
  session: AssistantSessionOptions,
  listener: AssistantListener,
): AssistantSession {
  const log = options.log ?? (() => {});
  const confine = options.confine ?? unconfined;
  const serverName = session.tools?.server.name ?? null;
  const allowedTools = new Set(session.tools?.names ?? []);
  let child: ReturnType<typeof startProcess> | null = null;
  let ended = false;
  let closing = false;
  let turnRunning = false;
  let interruptRequested = false;
  let interruptTimer: NodeJS.Timeout | null = null;
  let startTimer: NodeJS.Timeout | null = null;
  let threadId: string | null = null;
  let turnId: string | null = null;
  let nextId = 1;
  /** Messages sent before the thread started. */
  const queued: string[] = [];
  /** Answers whose text streamed: a completed one that did not gives its text at once. */
  const streamed = new Set<string>();
  let tail: () => string = () => "";

  const emit = (event: AssistantEvent) => {
    if (ended) return;
    if (event.type === "failed") ended = true;
    listener(event);
  };

  const fail = (failure: AssistantFailure) => {
    if (ended) return;
    turnRunning = false;
    emit({ type: "failed", failure });
    if (interruptTimer !== null) clearTimeout(interruptTimer);
    if (startTimer !== null) clearTimeout(startTimer);
    if (child !== null) void endProcess(child, 500);
  };

  /** The tripwire: a fixed word of Codex's protocol, never what it carried. */
  const trip = (what: string) => {
    log("assistants.codex-tripwire", { what: what.slice(0, 80) });
    fail({
      code: "refused-tool",
      message: "Codex tried something other than Sondine's tools, so Sondine stopped it.",
    });
  };

  const write = (message: unknown) => {
    if (child === null || ended) return;
    child.stdin.write(`${JSON.stringify(message)}\n`);
  };

  const request = (method: string, params: unknown) => {
    const id = nextId;
    nextId += 1;
    write({ id, method, params });
    return id;
  };

  let threadRequest: number | null = null;
  let turnRequest: number | null = null;
  const startTurn = (text: string) => {
    turnRequest = request("turn/start", {
      threadId,
      input: [{ type: "text", text }],
    });
  };

  const endTurn = (event: AssistantEvent) => {
    turnRunning = false;
    turnId = null;
    streamed.clear();
    if (interruptTimer !== null) clearTimeout(interruptTimer);
    interruptTimer = null;
    interruptRequested = false;
    emit(event);
  };

  /** An item Codex started or completed: allowed, or the session stops. */
  const onItem = (item: unknown, completed: boolean) => {
    const type = field.string(item, "type") ?? "";
    if (!ALLOWED_ITEMS.has(type)) return trip(`a ${type} item`);
    const id = field.string(item, "id") ?? "";
    if (type === "mcpToolCall") {
      const server = field.string(item, "server");
      const tool = field.string(item, "tool") ?? "";
      if (server !== serverName || !allowedTools.has(tool)) {
        return trip(`${String(server)} ${tool}`);
      }
      if (!completed) {
        emit({
          type: "tool-started",
          callId: id,
          tool,
          input: (item as Record<string, unknown>)["arguments"] ?? null,
        });
      } else {
        emit({ type: "tool-ended", callId: id, ok: field.string(item, "status") === "completed" });
      }
      return;
    }
    if (type === "agentMessage" && completed && !streamed.has(id)) {
      const text = field.string(item, "text") ?? "";
      if (text !== "") emit({ type: "text", delta: text });
    }
  };

  const onMessage = (message: Record<string, unknown>) => {
    const method = field.string(message, "method");
    const id = message["id"];
    // A request of Codex's (an approval, a question, a tool of the client's): never answered.
    if (method !== null && id !== undefined) return trip(method);
    if (method === null) {
      // An answer to one of Sondine's requests.
      const error = field.object(message, "error");
      if (id === 0) {
        if (error !== null)
          return fail({ code: "unavailable", message: "Codex refused to start." });
        write({ method: "initialized" });
        threadRequest = request("thread/start", {
          model: session.model,
          cwd: session.workingDirectory,
          approvalPolicy: "never",
          sandbox: "read-only",
          baseInstructions: session.instructions,
          ephemeral: true,
          config: codexThreadConfig(session),
        });
        return;
      }
      if (id === threadRequest) {
        if (startTimer !== null) clearTimeout(startTimer);
        startTimer = null;
        threadId = field.string(field.object(field.object(message, "result"), "thread"), "id");
        if (error !== null || threadId === null) {
          log("assistants.codex-thread-refused", {});
          return fail({
            code: "unavailable",
            message: "This version of Codex does not take Sondine's options.",
          });
        }
        for (const text of queued.splice(0)) startTurn(text);
        return;
      }
      if (id === turnRequest) {
        if (error !== null) return endTurn({ type: "turn-failed", failure: turnFailure(error) });
        turnId = field.string(field.object(field.object(message, "result"), "turn"), "id");
        if (interruptRequested && turnId !== null) request("turn/interrupt", { threadId, turnId });
      }
      return;
    }
    const params = field.object(message, "params");
    if (method === "item/started" || method === "item/completed") {
      return onItem(field.object(params, "item"), method === "item/completed");
    }
    if (method === "item/agentMessage/delta") {
      const delta = field.string(params, "delta") ?? "";
      streamed.add(field.string(params, "itemId") ?? "");
      if (delta !== "") emit({ type: "text", delta });
      return;
    }
    if (method === "turn/completed") {
      if (!turnRunning) return;
      const turn = field.object(params, "turn");
      const status = field.string(turn, "status");
      if (status === "interrupted" || interruptRequested) {
        return endTurn({ type: "turn-ended", reason: "interrupted" });
      }
      if (status === "completed") return endTurn({ type: "turn-ended", reason: "complete" });
      return endTurn({
        type: "turn-failed",
        failure: turnFailure(field.object(turn, "error")),
      });
    }
    if (QUIET_NOTIFICATIONS.has(method)) return;
    // A plan, a diff, a terminal, anything new: Codex doing more than answer.
    return trip(method);
  };

  const start = async () => {
    if (options.gate !== undefined) {
      try {
        await options.gate(session);
      } catch (error) {
        return fail({
          code: "unavailable",
          message: error instanceof Error ? error.message : "Codex could not be checked.",
        });
      }
      if (ended) return;
    }
    const { executable, env } = await options.locate();
    if (ended) return;
    if (executable === null) {
      return fail({ code: "unavailable", message: "Codex is not installed." });
    }
    const command = await confine({
      executable,
      args: CODEX_ASK_ARGUMENTS,
      workDirectory: session.workingDirectory,
      env: codexAppServerEnv(env),
    });
    if (ended) {
      command.release?.();
      return;
    }
    let spawned: ReturnType<typeof startProcess>;
    try {
      spawned = startProcess(command.executable, command.args, {
        env: command.env,
        cwd: command.cwd ?? session.workingDirectory,
      });
    } catch (error) {
      command.release?.();
      throw error;
    }
    child = spawned;
    spawned.stdin.on("error", () => {
      if (closing || ended) return;
      log("assistants.codex-stdin-failed", {});
      fail({ code: "crashed", message: "Codex stopped reading." });
    });
    command.started?.(groupSignal(spawned));
    tail = stderrTail(spawned.stderr);
    readJsonLines(spawned.stdout, onMessage, (reason) =>
      fail({ code: "protocol", message: `Codex sent an unreadable line (${reason}).` }),
    );
    spawned.on("error", () => fail({ code: "crashed", message: "Codex could not be started." }));
    spawned.once("close", () => command.release?.());
    spawned.on("exit", (code, signal) => {
      if (closing || ended) return;
      log("assistants.codex-exited", { code, signal, stderr: tail().length });
      fail({ code: "crashed", message: "Codex stopped." });
    });
    startTimer = setTimeout(
      () => fail({ code: "unavailable", message: "Codex did not start in time." }),
      options.startTimeoutMs ?? START_TIMEOUT_MS,
    );
    write({
      id: 0,
      method: "initialize",
      params: {
        clientInfo: { name: "sondine", title: "Sondine", version: "1" },
        capabilities: { optOutNotificationMethods: [...CODEX_ASK_SILENCED] },
      },
    });
  };

  void start().catch((error: unknown) => {
    log("assistants.codex-start-failed", {
      message: error instanceof Error ? error.message : String(error),
    });
    fail({ code: "crashed", message: "Codex could not be started." });
  });

  return {
    send(text) {
      if (ended) throw new Error("This session has ended.");
      if (turnRunning) throw new Error("A turn is already running.");
      turnRunning = true;
      if (threadId === null) queued.push(text);
      else startTurn(text);
    },
    interrupt() {
      if (!turnRunning || ended) return;
      if (threadId === null) {
        // The thread is not there yet: the message never left.
        queued.length = 0;
        turnRunning = false;
        emit({ type: "turn-ended", reason: "interrupted" });
        return;
      }
      interruptRequested = true;
      if (turnId !== null) request("turn/interrupt", { threadId, turnId });
      // A Codex that does not stop is ended: the turn counts as stopped.
      interruptTimer = setTimeout(() => {
        if (!turnRunning || ended) return;
        endTurn({ type: "turn-ended", reason: "interrupted" });
        fail({ code: "crashed", message: "Codex did not stop in time, so Sondine ended it." });
      }, options.interruptGraceMs ?? INTERRUPT_GRACE_MS);
    },
    async close() {
      closing = true;
      ended = true;
      turnRunning = false;
      if (interruptTimer !== null) clearTimeout(interruptTimer);
      if (startTimer !== null) clearTimeout(startTimer);
      if (child !== null) await endProcess(child);
    },
    running: () => turnRunning,
  };
}
