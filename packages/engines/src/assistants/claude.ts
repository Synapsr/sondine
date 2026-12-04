import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AssistantAccount,
  AssistantEvent,
  AssistantFailure,
  AssistantListener,
  AssistantModel,
  AssistantProvider,
  AssistantProviderId,
  AssistantSession,
  AssistantSessionOptions,
  AssistantStatus,
} from "./contract.ts";
import {
  endProcess,
  field,
  groupSignal,
  readJsonLines,
  startProcess,
  stderrTail,
  unconfined,
  MCP_CONFIG_DESCRIPTOR,
  type Confine,
  type Environment,
} from "./processes.ts";

// Claude through the user's own `claude` CLI (ADR 027), driven over its
// headless interface: `-p` with stream-json in and out. No SDK is bundled
// (it is not open source). The flags leave the model Sondine's tools only:
// no built-in tool, no setting, hook, memory, CLAUDE.md, plugin, slash
// command or MCP server of the user's, no session written to disk: the CLI
// never offers the model another tool. The CLI's `initialize` control request
// tells who is signed in and which models exist without reaching a model;
// `interrupt` stops a turn (and a turn that does not stop within 5 s ends its
// process). Both are the control messages the official SDKs send, not a
// documented CLI contract: a CLI that refuses them is "unsupported". The
// tripwire stops a session that shows another tool or an unknown kind of
// content anyway; it detects, the flags enforce.

/** Variables that keep the CLI from reaching anything but the model. */
export const QUIET_ENV: Readonly<Record<string, string>> = {
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DISABLE_TELEMETRY: "1",
  DISABLE_ERROR_REPORTING: "1",
  DISABLE_AUTOUPDATER: "1",
  ENABLE_CLAUDEAI_MCP_SERVERS: "false",
  CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
  CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: "1",
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
};

/** Every session and probe: nothing of the user's configuration, nothing on disk. */
export const CLAUDE_LOCKED_ARGUMENTS: readonly string[] = [
  "-p",
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  "--tools",
  "",
  "--strict-mcp-config",
  "--setting-sources",
  "",
  "--settings",
  '{"disableAllHooks":true}',
  "--disable-slash-commands",
  "--no-session-persistence",
  "--permission-mode",
  "dontAsk",
  "--permission-prompts",
  "none",
  // A second lock (2.1.322): no built-in tool that runs code, and no
  // settings file of the user's, whatever `--tools` says. Measured with the
  // tool-list check (`pnpm test:providers`, ADR 063).
  "--restricted",
];

const DETECT_TIMEOUT_MS = 20_000;

/** The sign-in as Claude Code describes it in `initialize` (`account`), or null. */
export type SignIn = Readonly<Record<string, unknown>> | null;

/** How long a confined start waits for the sign-in's refresh before it goes on without it. */
export const REFRESH_WAIT_MS = 60_000;

/**
 * Before a confined start (ADR 063): Claude Code, unconfined, with the
 * locked options and nothing of the user's text, asked only `initialize`,
 * in a new empty folder (never one a confined run could have written to).
 * It renews its sign-in there when less than 5 minutes are left (its own
 * threshold, measured with 2.1.322), and saves it in the keychain. Its
 * input then closes and it exits by itself; it is never stopped, so a
 * refresh it began always ends with the new token saved: Claude's refresh
 * token is single-use (ADR 063).
 *
 * Resolves when it exited, however long that takes, with the sign-in as it
 * described it (its `account`: e-mail, plan), which a confined CLI given a
 * token alone cannot say; the folder goes with it.
 */
export function refreshClaudeSignIn(command: {
  readonly executable: string;
  readonly env: Environment;
}): Promise<SignIn> {
  const folder = mkdtempSync(join(tmpdir(), "sondine-claude-refresh-"));
  const child = startProcess(command.executable, CLAUDE_LOCKED_ARGUMENTS, {
    env: { ...command.env, ...QUIET_ENV },
    cwd: folder,
  });
  let account: SignIn = null;
  return new Promise<SignIn>((resolve) => {
    const done = () => {
      rmSync(folder, { recursive: true, force: true });
      resolve(account);
    };
    child.stderr.resume();
    readJsonLines(
      child.stdout,
      (message) => {
        if (message["type"] !== "control_response") return;
        account = field.object(
          field.object(field.object(message, "response"), "response"),
          "account",
        );
        child.stdin.end();
      },
      () => child.stdin.end(),
    );
    child.once("error", done);
    child.once("exit", done);
    child.stdin.on("error", () => {});
    child.stdin.write(
      `${JSON.stringify({ type: "control_request", request_id: randomUUID(), request: { subtype: "initialize" } })}\n`,
    );
  });
}

/**
 * A refresh that ended this recently left more than 4 minutes to the token
 * (Claude Code renews it under 5): the next confined start skips its own.
 */
export const REFRESH_REUSE_MS = 60_000;

/**
 * A refresh still running after this long is given up on (its CLI left to
 * end on its own): the next start may try another, rather than every start
 * waiting on one that never ends.
 */
export const REFRESH_ABANDON_MS = 5 * 60_000;

/**
 * The sign-in's refresh before confined starts (ADR 063), one CLI at a
 * time: a refresh stays the one running until its process really exits,
 * however long the starts waiting on it waited; starts meanwhile wait on it
 * too, and one that ended within a minute serves the next. A start waits
 * `waitMs` at most, then goes on: a confined CLI holds no refresh token, so
 * it cannot spend one, only fail to use an expired access token.
 */
export function signInRefresher(options: {
  readonly refresh?: typeof refreshClaudeSignIn;
  readonly now?: () => number;
  readonly waitMs?: number;
  readonly abandonMs?: number;
  /** A fixed word, for the log. */
  readonly problem?: (what: "refresh-failed" | "refresh-slow" | "refresh-abandoned") => void;
}): (command: { readonly executable: string; readonly env: Environment }) => Promise<SignIn> {
  const refresh = options.refresh ?? refreshClaudeSignIn;
  const now = options.now ?? Date.now;
  const waitMs = options.waitMs ?? REFRESH_WAIT_MS;
  const abandonMs = options.abandonMs ?? REFRESH_ABANDON_MS;
  let running: Promise<void> | null = null;
  let endedAt = Number.NEGATIVE_INFINITY;
  /** The sign-in the last refresh described: what a start gets when it does not wait for one. */
  let known: SignIn = null;
  return async (command) => {
    if (running === null) {
      if (now() - endedAt < REFRESH_REUSE_MS) return known;
      const settle = () => {
        clearTimeout(abandon);
        if (running === mine) {
          endedAt = now();
          running = null;
        }
      };
      const mine: Promise<void> = refresh(command).then(
        (account) => {
          known = account;
          settle();
        },
        () => {
          options.problem?.("refresh-failed");
          settle();
        },
      );
      const abandon = setTimeout(() => {
        if (running !== mine) return;
        options.problem?.("refresh-abandoned");
        running = null;
      }, abandonMs);
      abandon.unref();
      running = mine;
    }
    let timer: NodeJS.Timeout | undefined;
    const slow = new Promise<"slow">((resolve) => {
      timer = setTimeout(() => resolve("slow"), waitMs);
    });
    const current: Promise<void> = running;
    const how = await Promise.race([current.then(() => "done" as const), slow]);
    clearTimeout(timer);
    if (how === "slow") options.problem?.("refresh-slow");
    return known;
  };
}

/** Where Claude Code keeps its sign-in in the login keychain (2.1.322): its service and account. */
export function claudeKeychainItem(env: Environment): {
  readonly service: string;
  readonly account: string;
} {
  const configuration = env["CLAUDE_CONFIG_DIR"];
  const suffix =
    configuration === undefined || configuration === ""
      ? ""
      : `-${createHash("sha256").update(configuration.normalize("NFC")).digest("hex").slice(0, 8)}`;
  const user = env["USER"] ?? "";
  return {
    service: `Claude Code-credentials${suffix}`,
    account: /^[a-zA-Z0-9._-]+$/u.test(user) ? user : "claude-code-user",
  };
}

/** The access token in what Claude Code stores (`{ claudeAiOauth: { accessToken, expiresAt } }`), unexpired. */
export function accessTokenOf(stored: string, nowMs: number): string | null {
  let text = stored.trim();
  // `security -w` gives a value it cannot print as hex.
  if (/^[0-9a-f]+$/iu.test(text) && text.length % 2 === 0) {
    text = Buffer.from(text, "hex").toString("utf8");
  }
  try {
    const oauth = field.object(JSON.parse(text), "claudeAiOauth");
    const token = field.string(oauth, "accessToken");
    const expiresAt = field.number(oauth, "expiresAt");
    if (token === null || token === "") return null;
    return expiresAt !== null && expiresAt <= nowMs ? null : token;
  } catch {
    return null;
  }
}

/**
 * Sondine as the broker of Claude's sign-in (ADR 063): outside the
 * confinement, after the refresh, it reads Claude Code's own item (the
 * login keychain's, else `.credentials.json` in its configuration folder)
 * and keeps the access token alone, for the confined CLI's environment.
 * Never the refresh token, never logged, never written anywhere.
 */
export async function readClaudeAccessToken(
  env: Environment,
  options: {
    readonly now?: () => number;
    readonly security?: (args: readonly string[]) => Promise<string | null>;
    readonly readFile?: (path: string) => Promise<string | null>;
  } = {},
): Promise<string | null> {
  const now = options.now ?? Date.now;
  const security =
    options.security ??
    ((args: readonly string[]) =>
      new Promise<string | null>((resolve) => {
        execFile(
          "/usr/bin/security",
          [...args],
          // Its home finds the login keychain; nothing else of Sondine's.
          {
            env: { HOME: env["HOME"] ?? "", USER: env["USER"] ?? "" },
            timeout: 5_000,
            maxBuffer: 64 * 1024,
          },
          (error, stdout) => resolve(error === null ? stdout : null),
        );
      }));
  const item = claudeKeychainItem(env);
  const kept = await security([
    "find-generic-password",
    "-a",
    item.account,
    "-w",
    "-s",
    item.service,
  ]);
  if (kept !== null) return accessTokenOf(kept, now());
  const folder =
    env["CLAUDE_CONFIG_DIR"] ?? (env["HOME"] === undefined ? null : join(env["HOME"], ".claude"));
  if (folder === null) return null;
  const read =
    options.readFile ??
    ((path: string) =>
      readFile(path, "utf8").then(
        (text) => text,
        () => null,
      ));
  const file = await read(join(folder, ".credentials.json"));
  return file === null ? null : accessTokenOf(file, now());
}

/** After an interrupt, the turn's end; then the process is ended. */
const INTERRUPT_GRACE_MS = 5_000;
/** The oldest version these flags and control messages were checked with (`--restricted`: 2.1.322). */
export const CLAUDE_MIN_VERSION = "2.1.322";

/**
 * Sondine's word on Claude's models (ADR 028, ADR 063): Sonnet, measured on
 * Téo's days for the journal (more titles that say what a commitment is
 * about than Haiku, as often supported, twice as fast); Haiku advised
 * against, weaker on the journal's long transcripts.
 */
const CLAUDE_RECOMMENDED = "sonnet";
const CLAUDE_NOT_RECOMMENDED = "haiku";

/** The model family an id names: `sonnet`, `claude-sonnet-5-5`, `claude-sonnet-5-5[1m]` all give `sonnet`. */
const family = (id: string) => /\b(sonnet|haiku|opus|fable)\b/u.exec(id)?.[1] ?? null;

function recommendation(id: string): "recommended" | "not-recommended" | null {
  const name = family(id);
  if (name === CLAUDE_RECOMMENDED) return "recommended";
  if (name === CLAUDE_NOT_RECOMMENDED) return "not-recommended";
  return null;
}
/** Content blocks an answer may hold; anything else stops the session. */
export const KNOWN_BLOCKS: ReadonlySet<string> = new Set([
  "text",
  "thinking",
  "redacted_thinking",
  "tool_use",
]);

const versionParts = (value: string) =>
  (/^(\d+)\.(\d+)\.(\d+)/u.exec(value) ?? []).slice(1).map(Number);

/** `a >= b` for dotted numeric versions; an unreadable version is not newer. */
export function versionAtLeast(version: string, minimum: string): boolean {
  const a = versionParts(version);
  const b = versionParts(minimum);
  if (a.length !== 3 || b.length !== 3) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i]! !== b[i]!) return a[i]! > b[i]!;
  }
  return true;
}

/**
 * The MCP configuration of a session: Sondine's relay or its local endpoint
 * only. The relay's carries no secret (its key is in the relay's own
 * environment); the endpoint's holds its key, so it is never put on the
 * command line but written on a descriptor (`claudeSessionArguments`).
 */
export function claudeMcpConfig(server: AssistantSessionOptions["tools"]): string {
  if (server === null) return JSON.stringify({ mcpServers: {} });
  const config =
    server.server.kind === "stdio"
      ? { type: "stdio", command: server.server.command, args: [...server.server.args] }
      : {
          type: "http",
          url: server.server.url,
          headers: { Authorization: `Bearer ${server.server.key}` },
        };
  return JSON.stringify({ mcpServers: { [server.server.name]: config } });
}

/**
 * Where the CLI reads its MCP configuration: inline for the relay's, which
 * holds no secret; for the endpoint's, from the descriptor it is written on
 * (measured with 2.1.322: `--mcp-config /dev/fd/4` is read, the header sent).
 */
export function claudeMcpConfigArgument(server: AssistantSessionOptions["tools"]): string {
  return server?.server.kind === "http"
    ? `/dev/fd/${MCP_CONFIG_DESCRIPTOR}`
    : claudeMcpConfig(server);
}

export const claudeToolName = (server: string, tool: string) => `mcp__${server}__${tool}`;

export function claudeSessionArguments(options: AssistantSessionOptions): string[] {
  const args = [
    ...CLAUDE_LOCKED_ARGUMENTS,
    "--include-partial-messages",
    "--model",
    options.model,
    "--system-prompt",
    options.instructions,
  ];
  if (options.effort !== null) args.push("--effort", options.effort);
  if (options.tools !== null) {
    const { server, names } = options.tools;
    args.push(
      "--mcp-config",
      claudeMcpConfigArgument(options.tools),
      "--allowedTools",
      names.map((name) => claudeToolName(server.name, name)).join(","),
    );
  }
  return args;
}

/**
 * Who answers, from the `initialize` answer: the same sign-in `claude auth
 * status` reads, in the process detection starts anyway for the models.
 */
export function accountOf(response: Record<string, unknown>): AssistantAccount | null {
  const account = field.object(response, "account");
  if (account === null) return null;
  const email = field.string(account, "email");
  const provider = field.string(account, "apiProvider");
  const subscription = field.string(account, "subscriptionType");
  // Bedrock, Vertex, Foundry: the cloud platform's terms, whatever the rest says.
  if (provider !== null && provider !== "firstParty") {
    return { email, plan: subscription === "" ? null : subscription, kind: "cloud" };
  }
  if (subscription !== null && subscription !== "") {
    const business = /\b(team|enterprise)\b/iu.test(subscription);
    return { email, plan: subscription, kind: business ? "business" : "personal" };
  }
  if (email !== null || field.string(account, "apiKeySource") !== null) {
    return { email, plan: null, kind: "api-key" };
  }
  return null;
}

/**
 * The CLI's models. Its `default` entry is an alias of a named one (the same
 * `resolvedModel`): the named one is kept and marked as the default.
 */
export function modelsOf(response: Record<string, unknown>): AssistantModel[] {
  const entries = field.array(response, "models");
  const resolvedDefault = field.string(
    entries.find((entry) => field.string(entry, "value") === "default"),
    "resolvedModel",
  );
  const named = (entry: unknown) =>
    field.string(entry, "value") !== "default" &&
    resolvedDefault !== null &&
    field.string(entry, "resolvedModel") === resolvedDefault;
  const aliasDropped = entries.some(named);
  return entries.flatMap((entry): AssistantModel[] => {
    const id = field.string(entry, "value");
    if (id === null || (id === "default" && aliasDropped)) return [];
    const efforts = field.boolean(entry, "supportsEffort")
      ? field
          .array(entry, "supportedEffortLevels")
          .filter((e): e is string => typeof e === "string")
      : [];
    return [
      {
        id,
        name: field.string(entry, "displayName") ?? id,
        description: field.string(entry, "description"),
        efforts,
        // The CLI's own default effort is "high" for every model that takes one.
        defaultEffort: efforts.includes("high") ? "high" : (efforts[0] ?? null),
        isDefault: aliasDropped ? named(entry) : id === "default",
        recommendation: recommendation(id),
      },
    ];
  });
}

const unsupported = (tail: string) =>
  /unknown option|unrecognized|invalid value|error: option/iu.test(tail);

export interface ClaudeProviderOptions {
  /**
   * Who it is in Sondine: Claude by default; « Codex (labo) » for the
   * development builds' fake second provider, which speaks this protocol.
   */
  readonly id?: AssistantProviderId;
  readonly name?: string;
  /** The development builds' fake: nothing it is sent leaves the Mac. */
  readonly lab?: boolean;
  /** The `claude` executable and the environment to start it with; null when it is not installed. */
  readonly locate: () => Promise<{ readonly executable: string | null; readonly env: Environment }>;
  readonly detectTimeoutMs?: number;
  readonly log?: (event: string, fields: Record<string, string | number | boolean | null>) => void;
  /** How the CLI runs confined (ADR 063); unconfined when absent. */
  readonly confine?: Confine;

  /** An empty private folder detection runs in, confined there. */
  readonly detectDirectory?: string;
}

export function createClaudeProvider(options: ClaudeProviderOptions): AssistantProvider {
  const log = options.log ?? (() => {});
  const id = options.id ?? "claude";
  const name = options.name ?? "Claude";
  const confine = options.confine ?? unconfined;

  const detect = async (signal?: AbortSignal): Promise<AssistantStatus> => {
    const { executable, env } = await options.locate();
    const base = {
      provider: id,
      name,
      executable,
      version: null,
      home:
        env["CLAUDE_CONFIG_DIR"] ?? (env["HOME"] === undefined ? null : `${env["HOME"]}/.claude`),
      account: null,
      models: [],
    };
    if (executable === null) return { ...base, state: "missing", problem: null };
    const command = await confine({
      executable,
      args: CLAUDE_LOCKED_ARGUMENTS,
      workDirectory: options.detectDirectory ?? tmpdir(),
      env: { ...env, ...QUIET_ENV },
    });
    if (signal?.aborted === true) {
      command.release?.();
      return { ...base, state: "failed", problem: "Claude Code did not answer." };
    }
    // A spawn that throws still gives back what the confinement opened.
    let child: ReturnType<typeof startProcess>;
    try {
      child = startProcess(command.executable, command.args, {
        env: command.env,
        ...(command.secret === undefined ? {} : { secret: command.secret }),
        ...((command.cwd ?? options.detectDirectory) === undefined
          ? {}
          : { cwd: command.cwd ?? options.detectDirectory }),
      });
    } catch (error) {
      command.release?.();
      throw error;
    }
    command.started?.(groupSignal(child));
    const tail = stderrTail(child.stderr);
    try {
      const response = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("timed out")),
          options.detectTimeoutMs ?? DETECT_TIMEOUT_MS,
        );
        const abort = () => reject(new Error("cancelled"));
        signal?.addEventListener("abort", abort, { once: true });
        readJsonLines(
          child.stdout,
          (message) => {
            if (message["type"] !== "control_response") return;
            const body = field.object(message, "response");
            clearTimeout(timer);
            if (field.string(body, "subtype") === "success") {
              resolve(field.object(body, "response") ?? {});
            } else reject(new Error("refused"));
          },
          () => {},
        );
        child.on("error", (error) => reject(error));
        child.on("exit", () => reject(new Error("exited")));
        // A CLI that closed its input (gone, or not) cannot be asked: it failed.
        child.stdin.on("error", () => reject(new Error("stdin")));
        child.stdin.write(
          `${JSON.stringify({ type: "control_request", request_id: randomUUID(), request: { subtype: "initialize" } })}\n`,
        );
      });
      const version = field.string(response, "claude_code_version");
      // Given a token alone, a confined CLI cannot say who is signed in: the
      // unconfined refresh said it (ADR 063).
      const account =
        accountOf(response) ??
        (command.signIn === undefined || command.signIn === null
          ? null
          : accountOf({ account: command.signIn }));
      const models = modelsOf(response);
      if (version === null || !versionAtLeast(version, CLAUDE_MIN_VERSION)) {
        return {
          ...base,
          version,
          state: "unsupported",
          problem: `Sondine needs Claude Code ${CLAUDE_MIN_VERSION} or newer.`,
        };
      }
      if (account === null) {
        return {
          ...base,
          version,
          models,
          state: "signed-out",
          problem: "Nobody is signed in to Claude Code.",
        };
      }
      return { ...base, version, account, models, state: "ready", problem: null };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log("assistants.claude-detect-failed", { reason });
      return unsupported(tail())
        ? {
            ...base,
            state: "unsupported",
            problem: "This version of Claude Code does not take Sondine's options.",
          }
        : { ...base, state: "failed", problem: "Claude Code did not answer." };
    } finally {
      await endProcess(child, 500);
      command.release?.();
    }
  };

  const open = (
    session: AssistantSessionOptions,
    listener: AssistantListener,
  ): AssistantSession => {
    let child: ReturnType<typeof startProcess> | null = null;
    let ended = false;
    let closing = false;
    let turnRunning = false;
    let interruptRequested = false;
    /** Messages sent before the process started. */
    const queued: string[] = [];
    let tail: () => string = () => "";
    let interruptTimer: NodeJS.Timeout | null = null;
    const allowed = new Set(
      session.tools === null
        ? []
        : session.tools.names.map((name) => claudeToolName(session.tools!.server.name, name)),
    );
    const prefix = session.tools === null ? "" : `mcp__${session.tools.server.name}__`;
    /** Text deltas seen per message id: a message that streamed none gives its text at once. */
    const streamed = new Set<string>();
    let currentMessage: string | null = null;
    /** An authentication failure the CLI reported in an assistant message. */
    let lastError: string | null = null;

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
      if (child !== null) void endProcess(child, 500);
    };

    const trip = (what: string) => {
      log("assistants.claude-tripwire", { tool: what.slice(0, 80) });
      fail({
        code: "refused-tool",
        message: "Claude offered a tool other than Sondine's, so Sondine stopped it.",
      });
    };

    const write = (message: unknown) => {
      if (child === null || ended) return;
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };

    const userMessage = (text: string) => ({
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
    });

    const onMessage = (message: Record<string, unknown>) => {
      const type = message["type"];
      if (type === "system" && message["subtype"] === "init") {
        // Fail closed: an init that does not list its tools and servers is not trusted.
        if (!Array.isArray(message["tools"]) || !Array.isArray(message["mcp_servers"])) {
          return trip("an init without its tool list");
        }
        const tools = field.array(message, "tools").map(String);
        const servers = field.array(message, "mcp_servers").map((s) => field.string(s, "name"));
        const offTool = tools.find((tool) => !allowed.has(tool));
        if (offTool !== undefined) return trip(offTool);
        const ownServer = session.tools?.server.name ?? null;
        const offServer = servers.find((name) => name !== ownServer);
        if (offServer !== undefined) return trip(`server ${String(offServer)}`);
        return;
      }
      if (type === "stream_event") {
        const event = field.object(message, "event");
        const kind = field.string(event, "type");
        if (kind === "message_start") {
          currentMessage = field.string(field.object(event, "message"), "id");
        } else if (kind === "content_block_start") {
          const block = field.object(event, "content_block");
          const blockType = field.string(block, "type");
          if (blockType === "tool_use" || blockType === "server_tool_use") {
            const name = field.string(block, "name") ?? "";
            if (!allowed.has(name)) return trip(name);
          }
        } else if (kind === "content_block_delta") {
          const delta = field.object(event, "delta");
          if (field.string(delta, "type") === "text_delta") {
            const text = field.string(delta, "text") ?? "";
            if (currentMessage !== null) streamed.add(currentMessage);
            if (text !== "") emit({ type: "text", delta: text });
          }
        }
        return;
      }
      if (type === "assistant") {
        const body = field.object(message, "message");
        const id = field.string(body, "id");
        const error = field.string(message, "error");
        if (error !== null) lastError = error;
        for (const block of field.array(body, "content")) {
          const blockType = field.string(block, "type") ?? "";
          if (!KNOWN_BLOCKS.has(blockType)) return trip(`a ${blockType} block`);
          if (blockType === "tool_use") {
            const name = field.string(block, "name") ?? "";
            if (!allowed.has(name)) return trip(name);
            emit({
              type: "tool-started",
              callId: field.string(block, "id") ?? randomUUID(),
              tool: name.slice(prefix.length),
              input: (block as Record<string, unknown>)["input"] ?? null,
            });
          } else if (blockType === "text" && (id === null || !streamed.has(id))) {
            const text = field.string(block, "text") ?? "";
            if (text !== "") emit({ type: "text", delta: text });
          }
        }
        return;
      }
      if (type === "user") {
        for (const block of field.array(field.object(message, "message"), "content")) {
          if (field.string(block, "type") !== "tool_result") continue;
          emit({
            type: "tool-ended",
            callId: field.string(block, "tool_use_id") ?? "",
            ok: field.boolean(block, "is_error") !== true,
          });
        }
        return;
      }
      if (type === "result") {
        turnRunning = false;
        if (interruptTimer !== null) clearTimeout(interruptTimer);
        interruptTimer = null;
        streamed.clear();
        const interrupted = interruptRequested;
        interruptRequested = false;
        const failedAuth = lastError === "authentication_failed";
        lastError = null;
        if (interrupted) return emit({ type: "turn-ended", reason: "interrupted" });
        if (message["subtype"] === "success" && message["is_error"] !== true && !failedAuth) {
          return emit({ type: "turn-ended", reason: "complete" });
        }
        return emit({ type: "turn-failed", failure: resultFailure(message, failedAuth) });
      }
    };

    const start = async () => {
      const { executable, env } = await options.locate();
      if (ended) return;
      if (executable === null) {
        return fail({ code: "unavailable", message: "Claude Code is not installed." });
      }
      // The relay's key goes in the CLI's environment, which the relay
      // inherits; the endpoint's, in the configuration on a descriptor.
      const server = session.tools?.server;
      const command = await confine({
        executable,
        args: claudeSessionArguments(session),
        workDirectory: session.workingDirectory,
        env: { ...env, ...QUIET_ENV, ...(server?.kind === "stdio" ? server.env : {}) },
      });
      if (ended) {
        command.release?.();
        return;
      }
      // A spawn that throws still gives back what the confinement opened.
      let spawned: ReturnType<typeof startProcess>;
      try {
        spawned = startProcess(command.executable, command.args, {
          env: command.env,
          ...(command.secret === undefined ? {} : { secret: command.secret }),
          ...(server?.kind === "http" ? { mcpConfig: claudeMcpConfig(session.tools) } : {}),
          cwd: command.cwd ?? session.workingDirectory,
        });
      } catch (error) {
        command.release?.();
        throw error;
      }
      child = spawned;
      // A CLI that closed its input, alive or not, takes no more messages:
      // the turn fails, never a question lost while the window waits.
      spawned.stdin.on("error", () => {
        if (closing || ended) return;
        log("assistants.claude-stdin-failed", {});
        fail({ code: "crashed", message: "Claude Code stopped reading." });
      });
      command.started?.(groupSignal(spawned));
      tail = stderrTail(spawned.stderr);
      readJsonLines(spawned.stdout, onMessage, (reason) =>
        fail({ code: "protocol", message: `Claude Code sent an unreadable line (${reason}).` }),
      );
      spawned.on("error", () =>
        fail({ code: "crashed", message: "Claude Code could not be started." }),
      );
      // The proxy's key ends with the process, however it ends.
      spawned.once("close", () => command.release?.());
      spawned.on("exit", (code, signal) => {
        if (closing || ended) return;
        log("assistants.claude-exited", { code, signal, stderr: tail().length });
        fail(
          unsupported(tail())
            ? {
                code: "unavailable",
                message: "This version of Claude Code does not take Sondine's options.",
              }
            : { code: "crashed", message: "Claude Code stopped." },
        );
      });
      for (const text of queued.splice(0)) write(userMessage(text));
    };

    void start().catch((error: unknown) => {
      log("assistants.claude-start-failed", {
        message: error instanceof Error ? error.message : String(error),
      });
      fail({ code: "crashed", message: "Claude Code could not be started." });
    });

    return {
      send(text) {
        if (ended) throw new Error("This session has ended.");
        if (turnRunning) throw new Error("A turn is already running.");
        turnRunning = true;
        if (child === null) queued.push(text);
        else write(userMessage(text));
      },
      interrupt() {
        if (!turnRunning || ended) return;
        if (child === null) {
          // Not started yet: the message never left.
          queued.length = 0;
          turnRunning = false;
          emit({ type: "turn-ended", reason: "interrupted" });
          return;
        }
        interruptRequested = true;
        write({
          type: "control_request",
          request_id: randomUUID(),
          request: { subtype: "interrupt" },
        });
        // A CLI that does not stop is ended: the turn counts as stopped.
        interruptTimer = setTimeout(() => {
          if (!turnRunning || ended) return;
          turnRunning = false;
          emit({ type: "turn-ended", reason: "interrupted" });
          fail({ code: "crashed", message: "Claude did not stop in time, so Sondine ended it." });
        }, INTERRUPT_GRACE_MS);
      },
      async close() {
        closing = true;
        ended = true;
        turnRunning = false;
        if (interruptTimer !== null) clearTimeout(interruptTimer);
        if (child !== null) await endProcess(child);
      },
      running: () => turnRunning,
    };
  };

  return { id, name, lab: options.lab === true, detect, open };
}

function resultFailure(message: Record<string, unknown>, failedAuth: boolean): AssistantFailure {
  const status = field.number(message, "api_error_status");
  const reason = field.string(message, "terminal_reason") ?? "";
  const text = field.string(message, "result") ?? "";
  if (failedAuth || status === 401 || /not logged in|please run \/login|authenticat/iu.test(text)) {
    return {
      code: "signed-out",
      message: "Claude Code is signed out. Run `claude` in a terminal to sign in.",
    };
  }
  if (status === 429 || /usage limit|rate limit|limit reached/iu.test(text)) {
    return { code: "usage-limit", message: "Your Claude plan's limit is reached for now." };
  }
  if (
    reason === "prompt_too_long" ||
    reason === "blocking_limit" ||
    /prompt is too long/iu.test(text)
  ) {
    return {
      code: "context-full",
      message: "This discussion is too long for the model. Start a new one.",
    };
  }
  return { code: "unavailable", message: "Claude did not answer. Try again in a moment." };
}
