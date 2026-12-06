import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  AssistantFailure,
  AssistantListener,
  AssistantSession,
  AssistantSessionOptions,
  McpHttpServer,
} from "./contract.ts";
import {
  endProcess,
  field,
  groupSignal,
  readJsonLines,
  startProcess,
  unconfined,
  type Confine,
  type ConfinedCommand,
  type Environment,
} from "./processes.ts";

// « Demander » with Antigravity (ADR 063): one `agy` per discussion, in
// print mode, its messages on stdin (`--input-format stream-json`), one
// turn each. The agent is the run's own (`sondine-ask`, no tool of its own,
// none of Antigravity's prompt); what the model can call is Antigravity's
// `call_mcp_tool`, on Sondine's MCP server alone, which the CLI reaches
// through the pass's gate (its key added there). Sondine's tools are loaded
// on demand by Antigravity, their schemas absent from the requests: they go
// in the agent's prompt. The CLI's own permissions allow `mcp(sondine/*)`
// and deny the rest (`--settings`), the gate refuses any other call in the
// model's answer, and the tripwire stops the discussion at a step that is
// not Sondine's.
//
// A turn stops on SIGINT, and with it the CLI (measured, 1.5.16): the next
// message starts it again in the same run folder, the conversation resumed
// (`--conversation`).

/** The run's agent, in its home's `.gemini/config/agents`. */
export const ANTIGRAVITY_ASK_AGENT = "sondine-ask";

/** Sondine's MCP server as the CLI names it (`mcp(sondine/*)`, `ServerName`). */
export const ANTIGRAVITY_ASK_SERVER = "sondine";

/**
 * The tools « Demander »'s requests may declare (measured, 1.5.16, with
 * `tools: []` and an MCP server configured): `call_mcp_tool`, the one way to
 * Sondine's tools; `list_resources` and `read_resource`, held by the gate to
 * Sondine's server, which offers no resource; and `manage_task`, added to
 * every agent, which acts on background tasks none of which can exist.
 */
export const ANTIGRAVITY_ASK_TOOLS: ReadonlySet<string> = new Set([
  "call_mcp_tool",
  "list_resources",
  "read_resource",
  "manage_task",
]);

/**
 * The CLI's own permissions for the session (`--settings`, never saved):
 * Sondine's server's tools allowed, without which print mode refuses the
 * call (measured); everything else denied, should a tool come back.
 */
export const ANTIGRAVITY_ASK_SETTINGS = {
  permissions: {
    allow: [`mcp(${ANTIGRAVITY_ASK_SERVER}/*)`],
    deny: ["command(*)", "unsandboxed(*)", "read_url(*)", "execute_url(*)", "write_file(*)"],
  },
} as const;

/** A tool of Sondine's server as its `tools/list` gives it. */
export interface SondineTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
}

/** The arguments of one CLI start; `conversation` resumes an earlier one. */
export function antigravityAskArguments(model: string, conversation: string | null): string[] {
  return [
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--disable-slash-commands",
    "--agent",
    ANTIGRAVITY_ASK_AGENT,
    "--model",
    model,
    "--settings",
    JSON.stringify(ANTIGRAVITY_ASK_SETTINGS),
    ...(conversation === null ? [] : ["--conversation", conversation]),
  ];
}

/** The run's agent: no tool of its own, Sondine's instructions, and its tools' schemas. */
export function antigravityAskAgent(instructions: string, tools: readonly SondineTool[]): string {
  const schemas = tools.map((tool) =>
    [
      `### ${tool.name}`,
      tool.description,
      `Arguments (JSON schema): ${JSON.stringify(tool.inputSchema)}`,
    ].join("\n"),
  );
  return [
    "---",
    `name: ${ANTIGRAVITY_ASK_AGENT}`,
    "description: Answers from Sondine's tools alone.",
    "tools: []",
    "excludeDefaultComponents: true",
    "mainAgent: true",
    "subagent: false",
    "---",
    "",
    instructions,
    "",
    `# Sondine's tools`,
    "",
    `Call them with call_mcp_tool, ServerName "${ANTIGRAVITY_ASK_SERVER}", ToolName the tool's name, Arguments as its schema says.`,
    "",
    ...schemas,
    "",
  ].join("\n");
}

/** The CLI's MCP configuration: Sondine's server, by the gate's address; no key. */
export function antigravityMcpConfig(url: string): string {
  return JSON.stringify({ mcpServers: { [ANTIGRAVITY_ASK_SERVER]: { url } } });
}

/** One message, as `--input-format stream-json` takes it. */
const message = (text: string) =>
  `${JSON.stringify({ event: "user", message: { content: text } })}\n`;

/**
 * The schemas of the session's tools, asked of Sondine's server with its
 * key (`initialize`, then `tools/list`), its MCP session ended after.
 */
export async function sondineToolSchemas(
  server: McpHttpServer,
  names: readonly string[],
  timeoutMs = 10_000,
): Promise<SondineTool[]> {
  const signal = AbortSignal.timeout(timeoutMs);
  const headers: Record<string, string> = {
    authorization: `Bearer ${server.key}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  const post = async (body: unknown) => {
    const answer = await fetch(server.url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
    if (!answer.ok) throw new Error(`Sondine's server answered ${answer.status}`);
    return answer;
  };
  const opened = await post({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "sondine-antigravity", version: "1" },
    },
  });
  const session = opened.headers.get("mcp-session-id");
  if (session !== null) headers["mcp-session-id"] = session;
  await opened.text();
  await (await post({ jsonrpc: "2.0", method: "notifications/initialized" })).text();
  const listed: unknown = await (
    await post({ jsonrpc: "2.0", id: 2, method: "tools/list" })
  ).json();
  if (session !== null) {
    await fetch(server.url, { method: "DELETE", headers, signal }).catch(() => undefined);
  }
  const wanted = new Set(names);
  return field
    .array(field.object(listed, "result"), "tools")
    .map((tool) => ({
      name: field.string(tool, "name") ?? "",
      description: field.string(tool, "description") ?? "",
      inputSchema: field.object(tool, "inputSchema") ?? { type: "object" },
    }))
    .filter((tool) => wanted.has(tool.name));
}

/** A fixed failure for a turn the CLI said failed: never its words, which may quote what was sent. */
function failureOf(error: string): AssistantFailure {
  if (/log(ged)? ?in|authenticat|eligib/i.test(error)) {
    return { code: "signed-out", message: "Antigravity is not signed in." };
  }
  if (/\b429\b|rate limit|quota|RESOURCE_EXHAUSTED|credits/i.test(error)) {
    return { code: "usage-limit", message: "Antigravity's limit is reached." };
  }
  if (/context|too long|token limit/i.test(error)) {
    return { code: "context-full", message: "The discussion is too long for the model." };
  }
  return { code: "unavailable", message: "Antigravity did not answer." };
}

export interface AntigravityAskOptions {
  /** The `agy` executable and the environment to start it with (ADR 027's locator). */
  readonly locate: () => Promise<{ readonly executable: string | null; readonly env: Environment }>;
  /**
   * How the CLI runs confined (ADR 063): a confinement for the session,
   * whose gate reaches Sondine's server (its URL, key and tools). Absent,
   * unconfined (tests): the CLI is given the server's URL itself.
   */
  readonly confine?: (mcp: {
    readonly url: string;
    readonly key: string;
    readonly server: string;
    readonly tools: ReadonlySet<string>;
  }) => Confine;
  /** The schemas of the session's tools (`sondineToolSchemas`; a test's otherwise). */
  readonly schemas?: (server: McpHttpServer, names: readonly string[]) => Promise<SondineTool[]>;
  /** How long an interrupted turn may take to end before the CLI is ended. */
  readonly interruptGraceMs?: number;
  readonly log?: (event: string, fields: Record<string, string | number | boolean | null>) => void;
}

/**
 * A step the discussion may have besides Sondine's calls: the message, the
 * answer, a checkpoint, and the note Antigravity adds when a conversation
 * resumes after an interrupted turn (`system_message`, measured).
 */
const QUIET_STEPS = new Set(["user_input", "agent_response", "checkpoint", "system_message"]);
const KNOWN_EVENTS = new Set(["init", "step_update", "result"]);

export function openAntigravitySession(
  options: AntigravityAskOptions,
  session: AssistantSessionOptions,
  listener: AssistantListener,
): AssistantSession {
  const names = new Set(session.tools?.names ?? []);
  let ended = false;
  let turn = false;
  let interrupting = false;
  let child: ReturnType<typeof startProcess> | null = null;
  let conversation: string | null = null;
  /** Counts the messages sent: a turn's work goes on only while it is the last one's. */
  let turns = 0;
  /** The session's confinement, made once: each start of the CLI reuses its folder and gate. */
  let prepared: Promise<{
    command: ConfinedCommand;
    prefix: readonly string[];
    cwd: string;
  }> | null = null;
  let own: string | null = null;
  const started = new Set<string>();

  /** The CLIs being ended: the confinement is given back only once each has exited. */
  const exiting = new Set<Promise<void>>();
  const stop = (process: ReturnType<typeof startProcess>) => {
    const ending = endProcess(process);
    exiting.add(ending);
    void ending.finally(() => exiting.delete(ending));
    return ending;
  };
  let released = false;
  /** Gives the confinement back (its gate, its folder), once, after every CLI exited. */
  const release = async () => {
    await Promise.allSettled(exiting);
    const ready = await prepared?.catch(() => null);
    if (released) return;
    released = true;
    ready?.command.release?.();
    if (own !== null) rmSync(own, { recursive: true, force: true });
    own = null;
  };
  const fail = (failure: AssistantFailure) => {
    if (ended) return;
    ended = true;
    turn = false;
    const running = child;
    child = null;
    if (running !== null) void stop(running);
    void release();
    listener({ type: "failed", failure });
  };
  const trip = (what: string) => {
    options.log?.("assistants.antigravity-tripwire", { what: what.slice(0, 60) });
    fail({ code: "refused-tool", message: "Antigravity went beyond Sondine's tools." });
  };

  const prepare = () => {
    prepared ??= (async () => {
      const server = session.tools?.server;
      if (server === undefined || server.kind !== "http") {
        throw new Error("Antigravity reaches Sondine over HTTP alone.");
      }
      const { executable, env } = await options.locate();
      if (executable === null) throw new Error("Antigravity is not installed.");
      const tools = await (options.schemas ?? sondineToolSchemas)(server, [...names]);
      const initial = antigravityAskArguments(session.model, null);
      const confine = options.confine?.({
        url: server.url,
        key: server.key,
        server: ANTIGRAVITY_ASK_SERVER,
        tools: names,
      });
      own =
        confine === undefined
          ? mkdtempSync(join(session.workingDirectory, `agy-ask-${randomUUID().slice(0, 8)}-`))
          : null;
      const command = await (confine ?? unconfined)({
        executable,
        args: initial,
        workDirectory: session.workingDirectory,
        env: own === null ? env : { ...env, HOME: own },
      });
      try {
        const home = command.env["HOME"] ?? own ?? session.workingDirectory;
        const config = join(home, ".gemini", "config");
        mkdirSync(join(config, "agents"), { recursive: true, mode: 0o700 });
        writeFileSync(
          join(config, "agents", `${ANTIGRAVITY_ASK_AGENT}.md`),
          antigravityAskAgent(session.instructions, tools),
          { mode: 0o600, flag: "wx" },
        );
        // Through the gate when confined (it adds the key); the server itself in tests.
        const gate = command.env["CLOUD_CODE_URL"];
        writeFileSync(
          join(config, "mcp_config.json"),
          antigravityMcpConfig(
            confine === undefined || gate === undefined ? server.url : `${gate}/mcp`,
          ),
          { mode: 0o600, flag: "wx" },
        );
      } catch (error) {
        command.release?.();
        throw error;
      }
      return {
        command,
        prefix: command.args.slice(0, command.args.length - initial.length),
        cwd: command.cwd ?? own ?? session.workingDirectory,
      };
    })();
    return prepared;
  };

  const start = ({ command, prefix, cwd }: Awaited<ReturnType<typeof prepare>>) => {
    const process = startProcess(
      command.executable,
      [...prefix, ...antigravityAskArguments(session.model, conversation)],
      { env: command.env, cwd },
    );
    child = process;
    command.started?.(groupSignal(process));
    readJsonLines(
      process.stdout,
      (event) => {
        if (child !== process || ended) return;
        const type = field.string(event, "event") ?? "";
        if (!KNOWN_EVENTS.has(type)) return trip(`event ${type}`);
        conversation ??= field.string(event, "conversation_id");
        if (type === "init") {
          const init = field.object(event, "init");
          if (field.string(init, "agent") !== ANTIGRAVITY_ASK_AGENT) return trip("agent");
          return;
        }
        if (type === "step_update") {
          const update = field.object(event, "step_update");
          conversation ??= field.string(update, "conversation_id");
          return step(update);
        }
        const result = field.object(event, "result");
        conversation = field.string(result, "conversation_id") || conversation;
        const status = field.string(result, "status");
        const error = field.string(result, "error") ?? "";
        turn = false;
        if (interrupting || (status !== "SUCCESS" && /interrupted/i.test(error))) {
          interrupting = false;
          // An interrupted CLI ends (measured): the next message starts another, resumed.
          child = null;
          void stop(process);
          return listener({ type: "turn-ended", reason: "interrupted" });
        }
        if (status === "SUCCESS") return listener({ type: "turn-ended", reason: "complete" });
        listener({ type: "turn-failed", failure: failureOf(error) });
      },
      () => trip("not-json"),
    );
    process.stderr.resume();
    process.on("close", () => {
      if (child !== process) return;
      child = null;
      if (ended) return;
      if (interrupting) {
        // Ended before it said so: the turn is over all the same.
        interrupting = false;
        turn = false;
        return listener({ type: "turn-ended", reason: "interrupted" });
      }
      if (turn) fail({ code: "crashed", message: "Antigravity stopped." });
    });
    process.stdin.on("error", () => undefined);
    // It could not start (or its pipes failed): the discussion ends, its confinement given back.
    process.on("error", () => {
      if (child === process) fail({ code: "crashed", message: "Antigravity did not start." });
    });
  };

  /** One step: an answer's words, Sondine's call, or what stops the discussion. */
  const step = (update: Record<string, unknown> | null) => {
    const kind = field.string(update, "step_type") ?? "";
    if (field.object(update, "subagent_info") !== null) return trip("subagent");
    if (QUIET_STEPS.has(kind)) {
      if (field.object(update, "tool_info") !== null) return trip("tool_info");
      const delta = field.string(update, "text_delta");
      if (kind === "agent_response" && delta !== null && delta !== "") {
        listener({ type: "text", delta });
      }
      return;
    }
    if (kind !== "tool") return trip(`step ${kind}`);
    const info = field.object(update, "tool_info");
    const parameters = field.object(info, "parameters");
    const tool = field.string(parameters, "ToolName") ?? "";
    if (
      field.string(update, "tool_name") !== "call_mcp_tool" ||
      field.string(parameters, "ServerName") !== ANTIGRAVITY_ASK_SERVER ||
      !names.has(tool)
    ) {
      return trip(`tool ${field.string(update, "tool_name") ?? ""}`);
    }
    const callId = `${conversation ?? "agy"}-${field.number(update, "step_index") ?? 0}`;
    const state = field.string(update, "state");
    if (!started.has(callId)) {
      started.add(callId);
      listener({
        type: "tool-started",
        callId,
        tool,
        input: parameters?.["Arguments"] ?? {},
      });
    }
    if (state === "DONE" || state === "ERROR") {
      listener({
        type: "tool-ended",
        callId,
        ok: state === "DONE" && field.object(info, "error") === null,
      });
    }
  };

  return {
    send: (text) => {
      if (ended) throw new Error("The discussion is over.");
      if (turn) throw new Error("A turn is already running.");
      turn = true;
      // This message's own turn: one stopped before the CLI was ready never goes out.
      const id = ++turns;
      void (async () => {
        try {
          const ready = await prepare();
          // The CLI an interrupted turn ended has exited before another starts:
          // never two on one conversation, one gate, one MCP session.
          if (child === null) await Promise.allSettled(exiting);
          if (ended || !turn || id !== turns) return;
          if (child === null) start(ready);
          child?.stdin.write(message(text));
        } catch (error) {
          options.log?.("assistants.antigravity-start-failed", {});
          fail({
            code: "unavailable",
            message: error instanceof Error ? error.message : "Antigravity did not start.",
          });
        }
      })();
    },
    interrupt: () => {
      if (!turn || ended) return;
      if (child === null) {
        // Not started yet: the turn ends before it began.
        turn = false;
        listener({ type: "turn-ended", reason: "interrupted" });
        return;
      }
      interrupting = true;
      const running = child;
      groupSignal(running)("SIGINT");
      const grace = setTimeout(
        () => groupSignal(running)("SIGKILL"),
        options.interruptGraceMs ?? 5_000,
      );
      running.once("close", () => clearTimeout(grace));
    },
    close: async () => {
      ended = true;
      turn = false;
      const running = child;
      child = null;
      if (running !== null) {
        running.stdin.end();
        void stop(running);
      }
      await release();
    },
    running: () => turn,
  };
}
