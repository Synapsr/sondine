import {
  ANTIGRAVITY_ASK_TOOLS,
  antigravityConfinement,
  CLAUDE_HOSTS,
  CODEX_HOSTS,
  claudeConfinement,
  codexAuthFile,
  codexConfinement,
  codexSignInRefresher,
  EngineError,
  egressProxyOnDemand,
  readClaudeAccessToken,
  signInRefresher,
  startAntigravityGate,
  startEgressProxy,
  sweepConfinedFolders,
  type Confine,
  type EgressRefusal,
  type GateRefusal,
} from "@sondine/engines";
import { labSettings } from "../flow-lab";
import type { CoreConfigShape } from "../config";
import { log } from "../log";
import type { ChatKeysService, EndpointHold } from "./chat-keys";

// The AI providers confined (ADR 063): each CLI under Sondine's sandbox
// profile, reaching its provider only through this core's egress proxy for
// that provider's hosts, with a key per process. One proxy per list of
// hosts, started at its provider's first confined start. Its log says why
// it refused and how many times so far, never what was asked: a host name
// can carry what was read.

const refusals = new Map<EgressRefusal, number>();

/** A refusal's log line: its fixed reason, and the count of that reason since the core started. */
export function noteRefusal(reason: EgressRefusal): void {
  const count = (refusals.get(reason) ?? 0) + 1;
  refusals.set(reason, count);
  log.warn("confine.refused", { reason, count });
}

/** One proxy per list of hosts: a provider's tunnels never reach another's. */
const proxies = new Map<string, ReturnType<typeof egressProxyOnDemand>>();

/** The proxy for `hosts`, started at its first confined start (again after a failed start). */
export function egressProxyFor(hosts: readonly string[]) {
  const id = [...hosts].sort().join(",");
  let proxy = proxies.get(id);
  if (proxy === undefined) {
    proxy = egressProxyOnDemand(() => startEgressProxy({ hosts, refused: noteRefusal }));
    proxies.set(id, proxy);
  }
  return proxy.get();
}

/** Closes every provider's proxy (a test's end; the core's ends with its process). */
export async function closeEgressProxies(): Promise<void> {
  const open = [...proxies.values()];
  proxies.clear();
  await Promise.all(open.map((proxy) => proxy.close()));
}

/**
 * A crashed core's confined folders, removed once, at this core's start
 * (`aiProviders`, which every confined start is made by): never by a start
 * itself, so a test's detection never reaches the real folder.
 */
let swept = false;
export function sweepOnce(): void {
  if (swept) return;
  swept = true;
  const count = sweepConfinedFolders();
  if (count > 0) log.info("confine.swept", { count });
}

/** The core's one refresher: the journal's starts and « Demander »'s share it. */
const refreshSignIn = signInRefresher({
  problem: (what) => log.warn(`confine.${what}`, {}),
});

/**
 * How the core starts Claude: confined outside the flow lab (whose fake is
 * no CLI of the user's), else as it is. Each confined start is preceded by
 * the sign-in's refresh, unconfined and with nothing of the user's text;
 * then Sondine hands the confined CLI the access token alone.
 */
export function claudeConfine(
  config: CoreConfigShape,
  options: {
    /** Other ports of this Mac the CLI may reach, read at each start: « Demander »'s MCP endpoint. */
    readonly ports?: () => readonly number[];
    /**
     * Keeps those ports listening until the confined process has exited:
     * taken when they are given, released by its `release`.
     */
    readonly hold?: () => EndpointHold;
  } = {},
  /** For tests: what a start reads outside the confinement, where its folder is made, and the confinement. */
  deps: {
    readonly refresh?: typeof refreshSignIn;
    readonly readToken?: typeof readClaudeAccessToken;
    readonly parent?: string;
    readonly confinement?: typeof claudeConfinement;
  } = {},
): Confine | undefined {
  if (import.meta.env.DEV && labSettings(config) !== null) return undefined;
  const refresh = deps.refresh ?? refreshSignIn;
  const readToken = deps.readToken ?? readClaudeAccessToken;
  const confinement = deps.confinement ?? claudeConfinement;
  return async (command) => {
    // Who is signed in, as the unconfined refresh said it.
    const signIn = await refresh(command);
    // Sondine reads the access token, outside; the CLI never reaches a keychain.
    const accessToken = await readToken(command.env);
    const egress = await egressProxyFor(CLAUDE_HOSTS);
    const ports = options.ports?.() ?? [];
    // Held before the profile names them, released once the process exited;
    // released at once if the confinement cannot even be made.
    const hold = ports.length > 0 ? options.hold?.() : undefined;
    let confined: ReturnType<ReturnType<typeof claudeConfinement>>;
    try {
      confined = confinement({
        proxy: egress,
        accessToken,
        ports,
        ...(deps.parent === undefined ? {} : { parent: deps.parent }),
        cleanupRefused: (reason) => log.warn("confine.cleanup-refused", { reason }),
      })(command);
    } catch (error) {
      hold?.release();
      throw error;
    }
    return {
      ...confined,
      ...(hold === undefined ? {} : { started: hold.started }),
      release: () => {
        try {
          confined.release?.();
        } finally {
          hold?.release();
        }
      },
      signIn,
    };
  };
}

/**
 * « Demander »'s confinement (ADR 063): its sessions may reach the MCP
 * endpoint's port, and hold it until their process exited.
 */
export function chatConfine(
  config: CoreConfigShape,
  keys: Pick<ChatKeysService, "endpointPort" | "holdEndpoint">,
  deps?: Parameters<typeof claudeConfine>[2],
): Confine | undefined {
  return claudeConfine(
    config,
    {
      ports: () => {
        const port = keys.endpointPort();
        return port === null ? [] : [port];
      },
      // The endpoint listens until every confined process given its port exited.
      hold: () => keys.holdEndpoint(),
    },
    deps,
  );
}

/** The core's one renewal of Codex's sign-in: one at a time, by Codex itself (ADR 063). */
const codexSignIn = codexSignInRefresher({
  problem: (what) => log.warn(`confine.codex-${what}`, {}),
});

/**
 * How the core starts Codex for the journal (ADR 063): confined, given a
 * throwaway sign-in holding the access token alone, read (and renewed by
 * Codex, unconfined, only under its margin) just before. Without a sign-in
 * that lasts, nothing starts: the request fails « sign-in », and is never
 * sent unconfined. As it is in the flow lab, whose fake is no CLI of the
 * user's.
 */
export function codexConfine(
  config: CoreConfigShape,
  /** For tests: the sign-in read, where its folder is made, the confinement. */
  deps: {
    readonly signIn?: typeof codexSignIn;
    readonly parent?: string;
    readonly confinement?: typeof codexConfinement;
    readonly now?: () => number;
  } = {},
  /**
   * « Demander »'s (ADR 063): the MCP endpoint's port, read at each start and
   * held until the process exited, and code mode's host. The journal's has none.
   */
  options: {
    readonly ports?: () => readonly number[];
    readonly hold?: () => EndpointHold;
    readonly codeModeHost?: boolean;
  } = {},
): Confine | undefined {
  if (import.meta.env.DEV && labSettings(config) !== null) return undefined;
  const signIn = deps.signIn ?? codexSignIn;
  const confinement = deps.confinement ?? codexConfinement;
  const now = deps.now ?? Date.now;
  return async (command) => {
    const current = await signIn({
      executable: command.executable,
      env: command.env,
      parent: command.workDirectory,
    });
    if (current === null) {
      throw new EngineError("rejected", "codex has no sign-in that lasts", { reason: "sign-in" });
    }
    const egress = await egressProxyFor(CODEX_HOSTS);
    const ports = options.ports?.() ?? [];
    // Held before the profile names them, released once the process exited.
    const hold = ports.length > 0 ? options.hold?.() : undefined;
    let confined: ReturnType<ReturnType<typeof codexConfinement>>;
    try {
      confined = confinement({
        proxy: egress,
        authFile: codexAuthFile(current, now()),
        ...(ports.length > 0 ? { ports } : {}),
        ...(options.codeModeHost === true ? { codeModeHost: true } : {}),
        ...(deps.parent === undefined ? {} : { parent: deps.parent }),
        cleanupRefused: (reason) => log.warn("confine.cleanup-refused", { reason }),
      })(command);
    } catch (error) {
      hold?.release();
      throw error;
    }
    return hold === undefined
      ? confined
      : {
          ...confined,
          started: hold.started,
          release: () => {
            try {
              confined.release?.();
            } finally {
              hold.release();
            }
          },
        };
  };
}

/**
 * « Demander » with Codex (ADR 063): confined as the journal is, its sessions
 * reaching the MCP endpoint's port alone, holding it until their process
 * exited, and code mode's host allowed to run.
 */
export function codexAskConfine(
  config: CoreConfigShape,
  keys: Pick<ChatKeysService, "endpointPort" | "holdEndpoint">,
  deps?: Parameters<typeof codexConfine>[1],
): Confine | undefined {
  return codexConfine(config, deps, {
    ports: () => {
      const port = keys.endpointPort();
      return port === null ? [] : [port];
    },
    hold: () => keys.holdEndpoint(),
    codeModeHost: true,
  });
}

const gateRefusals = new Map<GateRefusal, number>();

/**
 * A gate's refusal (Antigravity, ADR 063): its fixed reason and its count,
 * never what was asked. A host or a path is what every pass asks and goes on
 * without (its telemetry, its updater, its `record…` paths): noted; a tool
 * offered, a missing key or a service that did not answer is warned.
 */
export function noteGateRefusal(reason: GateRefusal): void {
  const count = (gateRefusals.get(reason) ?? 0) + 1;
  gateRefusals.set(reason, count);
  if (reason === "host" || reason === "path") log.info("confine.gate-refused", { reason, count });
  else log.warn("confine.gate-refused", { reason, count });
}

/**
 * How the core starts Antigravity's `agy` (ADR 063): confined, its sign-in
 * read from the user's keychain by `agy` itself, behind a gate of the
 * pass's own that lets through the tools listed (`tools`) and nothing else,
 * and no generation at all for detection (`generation: false`). As it is in
 * the flow lab, whose locator finds no `agy`.
 */
export function antigravityConfine(
  config: CoreConfigShape,
  options: {
    readonly tools: ReadonlySet<string>;
    readonly generation?: boolean;
    /** « Demander »'s: Sondine's MCP server, reached through the gate with the session's key. */
    readonly mcp?: Parameters<typeof startAntigravityGate>[0]["mcp"];
  },
  /** For tests: where its folder is made, and how the gate starts. */
  deps: {
    readonly parent?: string;
    readonly startGate?: typeof startAntigravityGate;
  } = {},
): Confine | undefined {
  if (import.meta.env.DEV && labSettings(config) !== null) return undefined;
  const startGate = deps.startGate ?? startAntigravityGate;
  return antigravityConfinement({
    gate: () =>
      startGate({
        allowedTools: options.tools,
        ...(options.generation === false ? { generation: false } : {}),
        ...(options.mcp === undefined ? {} : { mcp: options.mcp }),
        refused: noteGateRefusal,
      }),
    ...(deps.parent === undefined ? {} : { parent: deps.parent }),
    cleanupRefused: (reason) => log.warn("confine.cleanup-refused", { reason }),
    gateCloseFailed: () => log.warn("confine.gate-close-failed", {}),
  });
}

/**
 * « Demander » with Antigravity (ADR 063): a confinement for the session,
 * its gate reaching Sondine's MCP server (the session's key added there) and
 * no tool but Antigravity's MCP ones; the endpoint held until the session's
 * last CLI exited. The CLI reaches the gate alone, never the endpoint.
 */
export function antigravityAskConfine(
  config: CoreConfigShape,
  keys: Pick<ChatKeysService, "holdEndpoint">,
  mcp: NonNullable<Parameters<typeof antigravityConfine>[1]["mcp"]>,
  deps?: Parameters<typeof antigravityConfine>[2],
): Confine | undefined {
  const confine = antigravityConfine(config, { tools: ANTIGRAVITY_ASK_TOOLS, mcp }, deps);
  if (confine === undefined) return undefined;
  return async (command) => {
    // Held before the gate opens, released once the session's last CLI exited.
    const hold = keys.holdEndpoint();
    let confined: Awaited<ReturnType<Confine>>;
    try {
      confined = await confine(command);
    } catch (error) {
      hold.release();
      throw error;
    }
    return {
      ...confined,
      started: hold.started,
      release: () => {
        try {
          confined.release?.();
        } finally {
          hold.release();
        }
      },
    };
  };
}
