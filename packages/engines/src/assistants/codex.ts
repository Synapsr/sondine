import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { endProcess, field, readJsonLines, startProcess, type Environment } from "./processes.ts";

// Codex CLI, for Sondine (ADR 063): its sign-in, read and kept fresh outside
// any confinement, and the options that lock `codex exec` to answering one
// request with no tool. Measured with codex-cli 0.171.0 and its source (tag
// `rust-v0.171.0`, `codex-rs/login/src/auth/manager.rs`).

/** Where Codex keeps its sign-in: `CODEX_HOME`, else `~/.codex`. */
export function codexHome(env: Environment): string | null {
  const home = env["CODEX_HOME"];
  if (home !== undefined && home !== "") return home;
  const user = env["HOME"];
  return user === undefined || user === "" ? null : join(user, ".codex");
}

/** What Sondine takes of a ChatGPT sign-in: the access token and its account, never the refresh token. */
export interface CodexSignIn {
  readonly accessToken: string;
  readonly accountId: string;
  /** When the access token expires (its JWT's `exp`), or null when it does not say. */
  readonly expiresAtMs: number | null;
  /** When Codex last renewed it, or null. */
  readonly lastRefreshMs: number | null;
}

/** A JWT's `exp`, in milliseconds, without verifying it (Codex does not either). */
function expiryOf(jwt: string): number | null {
  const payload = jwt.split(".")[1];
  if (payload === undefined) return null;
  try {
    const exp = field.number(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")), "exp");
    return exp === null ? null : exp * 1000;
  } catch {
    return null;
  }
}

/**
 * The ChatGPT sign-in in Codex's `auth.json`, read only, or null: none, an
 * API key (billed by use, not a subscription), or a store Sondine cannot
 * read (the keychain, when the user chose it).
 */
export function readCodexSignIn(env: Environment): CodexSignIn | null {
  const home = codexHome(env);
  if (home === null) return null;
  let auth: unknown;
  try {
    auth = JSON.parse(readFileSync(join(home, "auth.json"), "utf8"));
  } catch {
    return null;
  }
  const mode = field.string(auth, "auth_mode");
  if (mode !== null && mode !== "chatgpt") return null;
  const tokens = field.object(auth, "tokens");
  const accessToken = field.string(tokens, "access_token");
  const accountId = field.string(tokens, "account_id");
  if (accessToken === null || accessToken === "" || accountId === null || accountId === "") {
    return null;
  }
  const lastRefresh = Date.parse(field.string(auth, "last_refresh") ?? "");
  return {
    accessToken,
    accountId,
    expiresAtMs: expiryOf(accessToken),
    lastRefreshMs: Number.isNaN(lastRefresh) ? null : lastRefresh,
  };
}

/**
 * A confined Codex tries to renew a token that expires within 5 minutes
 * (`CHATGPT_ACCESS_TOKEN_REFRESH_WINDOW_MINUTES`), and cannot: Sondine hands
 * it one that lasts longer than this, or renews it first.
 */
export const CODEX_FRESH_MARGIN_MS = 15 * 60_000;
/** Codex renews a token whose expiry it cannot read once its last renewal is this old. */
const CODEX_REFRESH_INTERVAL_MS = 8 * 24 * 60 * 60_000;

/** Whether the sign-in can go to a confined Codex as it is, with no renewal. */
export function codexSignInFresh(signIn: CodexSignIn, nowMs: number): boolean {
  if (signIn.expiresAtMs !== null) return signIn.expiresAtMs > nowMs + CODEX_FRESH_MARGIN_MS;
  return signIn.lastRefreshMs !== null && signIn.lastRefreshMs > nowMs - CODEX_REFRESH_INTERVAL_MS;
}

/** How long Sondine waits for Codex to renew its sign-in: its app server lives no longer. */
const REFRESH_TIMEOUT_MS = 30_000;

/**
 * Codex renews its own sign-in, unconfined, with nothing of the user's
 * text: `codex app-server`, then `account/read { refreshToken: true }`, its
 * own code renewing and writing `auth.json` (re-reading it first, under its
 * file lock: another Codex's renewal meanwhile is reused). Sondine never
 * sends a refresh token itself. Run in a new empty folder, removed after.
 * Resolves whatever happened: the caller reads the file again.
 */
export async function refreshCodexSignIn(options: {
  readonly executable: string;
  readonly env: Environment;
  /** Where its new empty folder is made. */
  readonly parent: string;
  readonly timeoutMs?: number;
  /** For tests: configuration that points Codex at a local imitation. */
  readonly configure?: readonly string[];
  /** For tests: the app server's process, once started. */
  readonly onStarted?: (pid: number) => void;
}): Promise<void> {
  const folder = mkdtempSync(join(options.parent, "codex-refresh-"));
  let child: ReturnType<typeof startProcess> | null = null;
  try {
    child = startProcess(
      options.executable,
      [...CODEX_APP_SERVER_ARGUMENTS, ...(options.configure ?? [])],
      { env: codexAppServerEnv(options.env), cwd: folder },
    );
    if (child.pid !== undefined) options.onStarted?.(child.pid);
    const running = child;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, options.timeoutMs ?? REFRESH_TIMEOUT_MS);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const send = (message: Record<string, unknown>) =>
        running.stdin.write(`${JSON.stringify(message)}\n`);
      readJsonLines(
        running.stdout,
        (message) => {
          const id = field.number(message, "id");
          if (id === 0) {
            send({ method: "initialized" });
            send({ id: 1, method: "account/read", params: { refreshToken: true } });
          } else if (id === 1) {
            done();
          }
        },
        () => done(),
      );
      running.on("error", done);
      running.on("exit", done);
      running.stdin.on("error", done);
      send({
        id: 0,
        method: "initialize",
        params: { clientInfo: { name: "sondine", title: "Sondine", version: "1" } },
      });
    });
  } finally {
    if (child !== null) await endProcess(child, 2_000);
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Before each confined start (ADR 063): the sign-in as Codex keeps it, as is
 * while it lasts more than `CODEX_FRESH_MARGIN_MS`; else renewed by Codex
 * itself, one renewal at a time in Sondine, and read again. Null when there
 * is none, or it could not be renewed: the request then fails « sign-in »,
 * and is never sent unconfined.
 */
export function codexSignInRefresher(
  options: {
    readonly now?: () => number;
    readonly refresh?: typeof refreshCodexSignIn;
    readonly read?: typeof readCodexSignIn;
    readonly problem?: (what: "refresh-failed") => void;
  } = {},
): (command: {
  readonly executable: string;
  readonly env: Environment;
  readonly parent: string;
}) => Promise<CodexSignIn | null> {
  const now = options.now ?? Date.now;
  const refresh = options.refresh ?? refreshCodexSignIn;
  const read = options.read ?? readCodexSignIn;
  let renewing: Promise<void> | null = null;
  return async (command) => {
    const current = read(command.env);
    if (current !== null && codexSignInFresh(current, now())) return current;
    if (renewing === null) {
      renewing = refresh(command).finally(() => {
        renewing = null;
      });
    }
    await renewing;
    const renewed = read(command.env);
    if (renewed !== null && codexSignInFresh(renewed, now())) return renewed;
    options.problem?.("refresh-failed");
    return null;
  };
}

/**
 * The features of codex 0.171.0 that offer the model a tool or act on
 * their own (`codex features list`), each turned off: the shell and its
 * sessions, images, apps, plugins, browsers and the computer, goals,
 * sleeping, suggested and searched tools, skills, agents, hooks, the
 * daemon, the system proxy, and memories (a request never reads another's).
 * `apply_patch` has no switch (the model's metadata adds it): the profile
 * (a read-only sandbox, an empty folder) and the tripwire (a `file_change`
 * item stops the request) hold it; `codex.cli.test.ts` proves it is the
 * only tool left.
 */
export const CODEX_DISABLED_FEATURES: readonly string[] = [
  "shell_tool",
  "unified_exec",
  "unified_exec_tty",
  "shell_snapshot",
  "view_image",
  "image_generation",
  "apps",
  "plugins",
  "remote_plugin",
  "plugin_sharing",
  "browser_use",
  "browser_use_external",
  "browser_use_full_cdp_access",
  "in_app_browser",
  "computer_use",
  "goals",
  "sleep_tool",
  "tool_suggest",
  "code_mode_host",
  "skill_search",
  "skill_mcp_dependency_install",
  "multi_agent",
  "hooks",
  "daemon_auto_start",
  "system_proxy_fallback",
  "realtime_conversation",
  "memories",
];

/**
 * `codex exec` locked (ADR 063): no session kept, none of the user's
 * configuration (`--ignore-user-config`: their MCP servers, profiles,
 * instructions), a read-only sandbox of its own, no approval asked, no web
 * search, no history, no analytics, no memory, the tool features off. The
 * message comes on stdin (`-`), never as an argument.
 */
export const CODEX_LOCKED_ARGUMENTS: readonly string[] = [
  "exec",
  "--ephemeral",
  "--ignore-user-config",
  "--ignore-rules",
  "--skip-git-repo-check",
  "--sandbox",
  "read-only",
  "--json",
  "-c",
  'approval_policy="never"',
  "-c",
  'web_search="disabled"',
  "-c",
  'history.persistence="none"',
  "-c",
  "analytics.enabled=false",
  "-c",
  "memories.generate_memories=false",
  "-c",
  "memories.use_memories=false",
  // On unless said: a tool that asks the user (measured, 0.171.0).
  "-c",
  "tools.experimental_request_user_input.enabled=false",
  // On unless said: Codex's own skills, listed to the model in each request (measured).
  "-c",
  "skills.include_instructions=false",
  "-c",
  "skills.bundled.enabled=false",
  // On unless said, whatever `--disable multi_agent`: the sub-agents a model's
  // metadata asks for (`multi_agent_version`), offered as `spawn_agent` and
  // the like, which start a conversation of their own that no item shows
  // (measured, 0.171.0). Off, Codex resolves no agent runtime at all;
  // unless `multi_agent_v2` is on (an administrator's requirements may turn
  // it on): its own switch then hides the sub-agents' tools (measured).
  "-c",
  "agents.enabled=false",
  "-c",
  "features.multi_agent_v2.disable_native_tools=true",
  ...CODEX_DISABLED_FEATURES.flatMap((feature) => ["--disable", feature]),
];

/**
 * The throwaway sign-in a confined Codex reads (`CODEX_HOME/auth.json`), in
 * Codex's own format for a ChatGPT sign-in: the access token, also as the
 * identity token (a JWT carrying the same claims, read without being
 * verified), and an empty refresh token. Codex's format, not a documented
 * interface: `pnpm test:providers` checks it on each version (ADR 063).
 */
export function codexAuthFile(signIn: CodexSignIn, nowMs: number): string {
  return JSON.stringify({
    OPENAI_API_KEY: null,
    tokens: {
      id_token: signIn.accessToken,
      access_token: signIn.accessToken,
      refresh_token: "",
      account_id: signIn.accountId,
    },
    last_refresh: new Date(nowMs).toISOString(),
  });
}

/**
 * `codex app-server` as Sondine starts it, unconfined, to renew the
 * sign-in (and to detect Codex): the user's own Codex home, so their
 * configuration is read, but every lock `codex exec` has that the app
 * server takes: no analytics, no plugins nor apps (whose start fetched the
 * installed plugins, measured by Codex's review of #108), no memory, no
 * skills, no MCP server, every tool feature off. `codex.cli.test.ts` proves
 * what it then asks: the renewal and the account's routing alone.
 */
export const CODEX_APP_SERVER_ARGUMENTS: readonly string[] = [
  "app-server",
  "-c",
  "analytics.enabled=false",
  "-c",
  'history.persistence="none"',
  "-c",
  "memories.generate_memories=false",
  "-c",
  "memories.use_memories=false",
  "-c",
  "skills.include_instructions=false",
  "-c",
  "skills.bundled.enabled=false",
  "-c",
  "mcp_servers={}",
  ...CODEX_DISABLED_FEATURES.flatMap((feature) => ["--disable", feature]),
];

/**
 * Codex's own marker that starts an app server with remote control off for
 * this run (`CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED`, read once
 * at its start; its daemon sets it). Without it, an app server whose user
 * once turned remote control on for good would enroll this Mac as a Codex
 * host of their ChatGPT account, which a paired client could drive,
 * unconfined. No `-c` nor `--disable` turns it off in 0.171.0; only an
 * administrator's policy (`allow_remote_control = false`) does.
 */
export const CODEX_REMOTE_CONTROL_OFF = "CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED";

/** The environment Sondine's `codex app-server` starts with: the user's, remote control off. */
export function codexAppServerEnv(env: Environment): Environment {
  return { ...env, [CODEX_REMOTE_CONTROL_OFF]: "1" };
}
