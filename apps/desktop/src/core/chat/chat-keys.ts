import { createHash, randomBytes } from "node:crypto";
import type { ChatFocus, ChatToolFailure } from "@sondine/api";
import type { AgentCallDetail, ChatReads } from "@sondine/db";
import { anyProviderEnabled } from "@sondine/db";
import { Context, Effect, Layer } from "effect";
import { Database } from "../database";
import { log } from "../log";

// The keys of Sondine's own discussions (ADR 027). A discussion's agent
// reads Sondine through the same MCP edge as outside agents (ADR 011), with
// a key that lives in core's memory only: made when its session starts,
// dropped when it ends. The agent host listens while agent access is on or
// a key exists, and tells the two kinds apart by the key's prefix.

/** `sdc_` and 32 random bytes, base64url. */
export const CHAT_TOKEN_PATTERN = /^sdc_[A-Za-z0-9_-]{43}$/;

/** Which call a report is about. */
export interface ChatCallIdentity {
  /** The provider's id of the call (Claude Code's tool use id), when its request carries it. */
  readonly toolUseId: string | null;
  /** The arguments the call came with. */
  readonly args: unknown;
}

/** What the edge reports of a discussion's tool call. */
export interface ChatCall extends Partial<ChatCallIdentity> {
  readonly tool: string;
  readonly outcome: "ok" | "error" | "refused";
  readonly detail: AgentCallDetail;
  /** What the answer carried of Sondine's content, by id. */
  readonly reads: ChatReads;
  /** Why it failed, when it did; absent when the edge did not say. */
  readonly failure?: ChatToolFailure | null;
}

/** A confined process's hold on the endpoint's port (ADR 063). */
export interface EndpointHold {
  /**
   * The process runs: `signal` reaches its process group while it lives and
   * nothing once it exited (the engines' `groupSignal`), so a pid taken
   * since by another program is never signalled. At core's exit, past the
   * deadline, it gets SIGKILL.
   */
  readonly started: (signal: (signal: NodeJS.Signals) => void) => void;
  /** It has exited, or never started; idempotent. */
  readonly release: () => void;
}

/** How long the app's stop waits for the discussions' CLIs, closing and holds together. */
export const CLOSE_SESSIONS_MS = 5_000;
/** After SIGKILL, how long the stop waits for those processes' exit. */
export const KILLED_EXIT_MS = 1_000;

export interface ChatKey {
  readonly token: string;
  /** Ends the key: its session closes and the host may stop listening. */
  readonly revoke: () => void;
}

export interface ChatKeysService {
  readonly enabled: () => boolean;
  /** The user flipped the switch (already stored); turning it off revokes every key. */
  readonly setEnabled: (enabled: boolean) => void;
  /** `limit` reads the discussion's limit now (ADR 037); null reads everything. */
  readonly create: (onCall: (call: ChatCall) => void, limit?: () => ChatFocus | null) => ChatKey;
  /** The key's call sink and limit, or null when it is unknown or revoked. */
  readonly lookup: (hash: Buffer) => KeyEntry | null;
  readonly count: () => number;
  /** The live MCP session of a key; at most one. Returns its unregistration, or null when one exists. */
  readonly registerSession: (id: symbol, close: () => void) => (() => void) | null;
  readonly onChange: (listener: () => void) => () => void;
  /**
   * A provider was turned on or off, or another chosen for the journal: the
   * journal looks at who writes again, whatever the keys' own state (ADR 063).
   */
  readonly providersChanged: () => void;
  /** The host says whether it listens; a relay started before it would find no socket. */
  readonly setListening: (listening: boolean) => void;
  /** Resolves once the host listens, false after `timeoutMs`. */
  readonly whenListening: (timeoutMs: number) => Promise<boolean>;
  /**
   * The host's local MCP endpoint for confined CLIs (ADR 063), set while it
   * listens: `http://127.0.0.1:<port>/mcp`, or null.
   */
  readonly setEndpoint: (url: string | null) => void;
  /** Resolves with the endpoint once it listens, null after `timeoutMs`. */
  readonly whenEndpoint: (timeoutMs: number) => Promise<string | null>;
  /** The endpoint's port while it listens: what a confined CLI's profile lets it reach. */
  readonly endpointPort: () => number | null;
  /**
   * Keeps the endpoint listening while a confined CLI given its port lives,
   * whatever happens to its key: closed earlier, the port could be taken by
   * another program the CLI may still reach (ADR 063). Refused once the
   * app's stop has begun: no new process is given the port then.
   */
  readonly holdEndpoint: () => EndpointHold;
  /** How many confined processes still hold the endpoint's port. */
  readonly endpointHolds: () => number;
  /** The discussions' service says how it closes every CLI it started, at the app's stop. */
  readonly setSessionCloser: (close: (() => Promise<void>) | null) => void;
  /**
   * At core's exit, before the endpoint closes: every discussion's CLI
   * closed (those already closing, and detections, too) and its hold given
   * back, within one deadline (`timeoutMs`). Processes still holding the
   * port then get SIGKILL, and their exit is waited for (`killedExitMs`).
   * Bounded, so the app's exit never hangs: a process that outlived SIGKILL
   * that long would see the port closed, as core's exit frees it anyway
   * (ADR 027). While core runs, the endpoint listens until every hold is
   * back (agent-host `followHttp`).
   */
  readonly closeSessions: (timeoutMs?: number, killedExitMs?: number) => Promise<void>;
}

export interface KeyEntry {
  readonly id: symbol;
  readonly onCall: (call: ChatCall) => void;
  readonly limit: () => ChatFocus | null;
}

export class ChatKeys extends Context.Service<ChatKeys, ChatKeysService>()(
  "sondine/core/ChatKeys",
) {}

const hashOf = (token: string): string => createHash("sha256").update(token).digest("hex");

export function makeChatKeys(initiallyEnabled: boolean): ChatKeysService {
  let enabled = initiallyEnabled;
  const keys = new Map<string, KeyEntry>();
  const sessions = new Map<symbol, () => void>();
  const listeners = new Set<() => void>();
  let listening = false;
  const waiting = new Set<(listening: boolean) => void>();
  let endpoint: string | null = null;
  /** The live holds, with their process's signal once it runs. */
  const holders = new Set<{ signal: ((signal: NodeJS.Signals) => void) | null }>();
  /** The app's stop has begun: no new hold; a process started after the deadline is ended at once. */
  let stopping = false;
  let killing = false;
  let closer: (() => Promise<void>) | null = null;
  const awaitingEndpoint = new Set<(url: string | null) => void>();
  const holdsGone = async (timeoutMs: number) => {
    const until = Date.now() + timeoutMs;
    while (holders.size > 0 && Date.now() < until) {
      await new Promise((done) => setTimeout(done, 20));
    }
  };
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const drop = (hash: string) => {
    const key = keys.get(hash);
    if (key === undefined) return;
    keys.delete(hash);
    const close = sessions.get(key.id);
    sessions.delete(key.id);
    close?.();
    changed();
  };
  return {
    enabled: () => enabled,
    setEnabled(next) {
      if (next === enabled) return;
      enabled = next;
      if (!next) for (const hash of keys.keys()) drop(hash);
      changed();
    },
    create(onCall, limit = () => null) {
      if (!enabled) throw new Error("Discussions are off.");
      const token = `sdc_${randomBytes(32).toString("base64url")}`;
      const hash = hashOf(token);
      keys.set(hash, { id: Symbol("chat-key"), onCall, limit });
      changed();
      return { token, revoke: () => drop(hash) };
    },
    lookup(hash) {
      if (!enabled) return null;
      return keys.get(hash.toString("hex")) ?? null;
    },
    count: () => keys.size,
    registerSession(id, close) {
      if (sessions.has(id)) return null;
      sessions.set(id, close);
      return () => {
        if (sessions.get(id) === close) sessions.delete(id);
      };
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    providersChanged: changed,
    setListening(next) {
      listening = next;
      if (!next) return;
      for (const resolve of waiting) resolve(true);
    },
    whenListening(timeoutMs) {
      if (listening) return Promise.resolve(true);
      return new Promise((resolve) => {
        const done = (value: boolean) => {
          clearTimeout(timer);
          waiting.delete(done);
          resolve(value);
        };
        const timer = setTimeout(() => done(false), timeoutMs);
        waiting.add(done);
      });
    },
    setEndpoint(url) {
      endpoint = url;
      if (url === null) return;
      for (const resolve of awaitingEndpoint) resolve(url);
    },
    holdEndpoint() {
      if (stopping) throw new Error("Sondine is stopping.");
      const holder: { signal: ((signal: NodeJS.Signals) => void) | null } = { signal: null };
      holders.add(holder);
      changed();
      return {
        started(signal) {
          if (!holders.has(holder)) return;
          holder.signal = signal;
          if (killing) signal("SIGKILL");
        },
        release() {
          if (!holders.delete(holder)) return;
          changed();
        },
      };
    },
    endpointHolds: () => holders.size,
    setSessionCloser(close) {
      closer = close;
    },
    async closeSessions(timeoutMs = CLOSE_SESSIONS_MS, killedExitMs = KILLED_EXIT_MS) {
      stopping = true;
      const until = Date.now() + timeoutMs;
      const left = () => Math.max(0, until - Date.now());
      // The closing counts within the deadline: a closer that never ends stops nothing.
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        closer?.().catch(() => undefined),
        new Promise<void>((done) => {
          timer = setTimeout(done, left());
        }),
      ]);
      clearTimeout(timer);
      // A process's exit gives back its hold a moment after the close resolves.
      await holdsGone(left());
      if (holders.size === 0) return;
      // Past the deadline: those still given the port end now, and are waited for.
      killing = true;
      let killed = 0;
      for (const holder of holders) {
        if (holder.signal === null) continue;
        holder.signal("SIGKILL");
        killed += 1;
      }
      log.warn("chat.killed-at-stop", { killed, holds: holders.size });
      await holdsGone(killedExitMs);
      if (holders.size > 0) log.error("chat.holds-left-at-stop", { holds: holders.size });
    },
    endpointPort() {
      return endpoint === null ? null : Number(new URL(endpoint).port);
    },
    whenEndpoint(timeoutMs) {
      if (endpoint !== null) return Promise.resolve(endpoint);
      return new Promise((resolve) => {
        const done = (url: string | null) => {
          clearTimeout(timer);
          awaitingEndpoint.delete(done);
          resolve(url);
        };
        const timer = setTimeout(() => done(null), timeoutMs);
        awaitingEndpoint.add(done);
      });
    },
  };
}

export const chatKeysLayer = Layer.effect(
  ChatKeys,
  Effect.gen(function* () {
    const db = yield* Database;
    // Keys exist while any provider is on (ADR 063).
    return ChatKeys.of(makeChatKeys(anyProviderEnabled(db)));
  }),
);
