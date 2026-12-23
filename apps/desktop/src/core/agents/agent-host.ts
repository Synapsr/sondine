import { createHash, randomUUID } from "node:crypto";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from "node:http";
import type { AddressInfo, Server, Socket } from "node:net";
import {
  isJSONRPCErrorResponse,
  isJSONRPCNotification,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
  McpServer,
  WebStandardStreamableHTTPServerTransport,
  type JSONRPCMessage,
  type RequestId,
  type Transport,
} from "@modelcontextprotocol/server";
import {
  agentTools,
  ChatToolFailure,
  type ApiServices,
  type ChatFocus,
  type UsageCounter,
} from "@sondine/api";
import {
  agentClient,
  agentClientByTokenHash,
  contextEpisodeOf,
  selfPersonId,
  recordAgentCall,
  type AgentCallDetail,
  type ChatReads,
  type OpenedDatabase,
} from "@sondine/db";
import { Context, Effect, Layer } from "effect";
import * as z from "zod";
import { Api } from "../api-services";
import {
  CHAT_TOKEN_PATTERN,
  ChatKeys,
  type ChatCallIdentity,
  type ChatKeysService,
} from "../chat/chat-keys";
import { limitText, toolAllowed, withinLimit, type LimitLookups } from "../chat/chat-limit";
import { CoreConfig } from "../config";
import { Database } from "../database";
import { log } from "../log";
import { closePrivate, listenPrivate } from "../private-socket";
import { AgentAccess, type AgentAccessService } from "./agent-access";
import { makeToolRunner, serverInstructions, unknownFieldsMessage } from "./agent-tools";
import { UsageStatistics } from "../usage/usage-layer";
import { PolicyTransport } from "./policy-transport";
import {
  MAX_INBOUND_BYTES,
  SocketTransport,
  type PolicyReply,
  type TransportPolicy,
} from "./socket-transport";

// The MCP server checks a call's arguments before Sondine sees it, with
// Zod's messages: a field a tool does not take is named with those it does
// (core's process only, where the window's own forms say nothing of it).
z.config({ customError: unknownFieldsMessage });

// Core's side of agent access (ADR 011). While the user's switch is on, core
// listens on `run/mcp.sock` (0600, in the 0700 run directory: only this user
// can connect). The relay's first line carries the agent's key; core finds
// the agent by the key's sha256 and answers one line, then the socket is that
// agent's MCP session. Each tool call is checked twice at the edge: when it
// arrives (the agent still has access) and right before its answer leaves
// (still has access, and nothing was deleted since it arrived; otherwise the
// answer is withheld). What already left cannot be called back.
//
// Sondine's own discussions (ADR 027) come through the same edge with an
// `sdc_` key that lives in core's memory: core also listens while one
// exists, a discussion's calls go to the discussion rather than the agents'
// log, and turning discussions off closes their sessions only.

/** Calls one session may have in flight. Outside agents may open any number of sessions. */
export const MAX_CALLS_IN_FLIGHT = 2;
/** Connections still to say hello. */
const MAX_PENDING_HELLOS = 8;
const HELLO_TIMEOUT_MS = 5_000;
const MAX_HELLO_BYTES = 1_024;

export type HelloRefusal = "unknown" | "revoked" | "disabled" | "busy" | "bad-hello";

const REVOKED_TEXT =
  "This agent's access to Sondine was revoked or turned off. The user can connect it again in Sondine ▸ Settings ▸ Agents.";
const DELETED_TEXT =
  "Something was deleted or changed in Sondine while this was read, so this answer was withheld. Call the tool again.";
const BUSY_TEXT = "Sondine answers two calls at a time per session; wait for one to finish.";
const CHAT_ENDED_TEXT = "This discussion ended or was turned off in Sondine.";

/** The key format agents carry: `sdn_` and 32 random bytes, base64url. */
export const TOKEN_PATTERN = /^sdn_[A-Za-z0-9_-]{43}$/;

export const hashToken = (token: string): Buffer => createHash("sha256").update(token).digest();

const toolError = (id: RequestId, body: string): JSONRPCMessage => ({
  jsonrpc: "2.0",
  id,
  result: { content: [{ type: "text", text: body }], isError: true },
});

const requestError = (id: RequestId, message: string): JSONRPCMessage => ({
  jsonrpc: "2.0",
  id,
  error: { code: -32600, message },
});

/** What the log keeps for a tool name Sondine does not offer. */
const UNKNOWN_TOOL = "unknown_tool";

/** Private fields a tool's result carries to the edge, removed before it leaves. */
const DETAIL_META = "sondine/detail";
const READS_META = "sondine/reads";
const FAILURE_META = "sondine/failure";
/** Where Claude Code puts the id of its tool use in a `tools/call` request. */
const TOOL_USE_META = "claudecode/toolUseId";
const NO_READS: ChatReads = { episodes: [], people: [], items: [] };

export interface AgentHostOptions {
  readonly socketPath: string;
  readonly db: OpenedDatabase;
  readonly access: AgentAccessService;
  /** Sondine's own discussions' keys (ADR 027). */
  readonly chat: ChatKeysService;
  readonly services: ApiServices;
  /** The anonymous statistics (ADR 042). */
  readonly usage?: UsageCounter;
  readonly appVersion: string;
  readonly timeZone: string;
  readonly now?: () => number;
}

/** One call as the edge saw it end (or refused it). */
interface CallReport {
  readonly tool: string;
  readonly startedAt: number;
  readonly outcome: "ok" | "error" | "refused";
  readonly detail: AgentCallDetail;
  readonly bytes: number;
  readonly reads: ChatReads;
  /** Why it failed, for a discussion to say (an outside agent's log keeps the outcome only). */
  readonly failure: ChatToolFailure | null;
  /** Which call it was, for a discussion to find its line among calls running at once. */
  readonly call: ChatCallIdentity;
}

/**
 * Who made a request: Claude Code names its tool use in the request's
 * `_meta` (`claudecode/toolUseId`, the id its stream gave the call); the
 * arguments tell calls apart when a client says nothing.
 */
function identityOf(params: unknown): ChatCallIdentity {
  const record = (typeof params === "object" && params !== null ? params : {}) as Record<
    string,
    unknown
  >;
  const meta = record["_meta"];
  const toolUseId =
    typeof meta === "object" && meta !== null
      ? (meta as Record<string, unknown>)[TOOL_USE_META]
      : undefined;
  return {
    toolUseId: typeof toolUseId === "string" && toolUseId !== "" ? toolUseId : null,
    args: record["arguments"] ?? {},
  };
}

/** Who a session belongs to: an outside agent, or one of Sondine's discussions. */
interface Caller {
  /** Outside agents open as many sessions as they like; a discussion holds one per key. */
  readonly kind: "agent" | "discussion";
  readonly label: string;
  readonly stillAllowed: () => boolean;
  readonly endedText: string;
  readonly record: (report: CallReport) => void;
  /** A discussion's limit now (ADR 037): answers outside it are withheld. */
  readonly limit?: () => ChatFocus | null;
}

export interface AgentHostHandle {
  /** Listens now if the switch is on or a discussion holds a key, and follows both from then on. */
  readonly follow: () => void;
  readonly start: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

export function makeAgentHost(options: AgentHostOptions): AgentHostHandle {
  const { db, access, chat, socketPath } = options;
  const now = options.now ?? Date.now;
  const tools = agentTools();
  const runTool = makeToolRunner(options.services, options.timeZone, options.usage);
  let server: Server | null = null;
  let pendingHellos = 0;
  let sessions = 0;
  /** Every accepted socket, greeted or not. */
  const sockets = new Set<Socket>();
  const toolNames = new Set<string>(tools.map((tool) => tool.name));
  // Starts and stops run one after the other, in the order asked.
  let chain: Promise<void> = Promise.resolve();
  /** The app's stop was asked: the follows queued behind it, or heard after, do nothing. */
  let stopped = false;
  const serially = (step: () => Promise<void>) => {
    chain = chain.then(step, step);
    return chain;
  };

  const stillAllowed = (agentId: number) => {
    if (!access.enabled()) return false;
    const agent = agentClient(db, agentId);
    return agent !== null && agent.revokedAtMs === null;
  };

  const record = (
    agentId: number,
    tool: string,
    startedAt: number,
    outcome: "ok" | "error" | "refused",
    detail: AgentCallDetail,
    bytes: number,
  ) => {
    try {
      recordAgentCall(db, {
        clientId: agentId,
        atMs: startedAt,
        tool,
        detail,
        outcome,
        durationMs: now() - startedAt,
        resultBytes: bytes,
      });
    } catch (error) {
      // A removed agent's last call has no row to attach to.
      log.warn("agents.log-failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const agentCaller = (agentId: number): Caller => ({
    kind: "agent",
    label: `agent-${agentId}`,
    stillAllowed: () => stillAllowed(agentId),
    endedText: REVOKED_TEXT,
    record: (report) =>
      record(agentId, report.tool, report.startedAt, report.outcome, report.detail, report.bytes),
  });

  const chatCaller = (hash: Buffer): Caller => ({
    kind: "discussion",
    label: "discussion",
    stillAllowed: () => chat.lookup(hash) !== null,
    endedText: CHAT_ENDED_TEXT,
    record: ({ tool, outcome, detail, reads, failure, call }) =>
      chat.lookup(hash)?.onCall({ tool, outcome, detail, reads, failure, ...call }),
    limit: () => chat.lookup(hash)?.limit() ?? null,
  });

  const dayOf = new Intl.DateTimeFormat("en-CA", {
    timeZone: options.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const limitLookups: LimitLookups = {
    episode: async (episodeId) => {
      try {
        const { episode } = await options.services.episodes.get({ episodeId });
        return {
          day: dayOf.format(episode.startedAtMs),
          people: [...episode.people, ...episode.recognized].map((person) => person.id),
        };
      } catch {
        return null;
      }
    },
    itemEpisode: (itemId) => contextEpisodeOf(db, itemId),
    selfId: () => selfPersonId(db),
  };

  const openSession = (
    caller: Caller,
    /** The transport carrying the session, the edge's policy around it. */
    carry: (policy: TransportPolicy) => Transport,
    register: (close: () => void) => () => void,
  ) => {
    const mcp = new McpServer(
      { name: "sondine", version: options.appVersion },
      { instructions: serverInstructions(options.timeZone) },
    );
    for (const tool of tools) {
      mcp.registerTool(
        tool.name,
        {
          description: tool.meta.description,
          inputSchema: tool.input,
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: tool.meta.idempotentHint,
            openWorldHint: false,
          },
        },
        async (args: unknown) => {
          // Nothing of a withheld answer leaves, so the discussion read none of it.
          const withheld = (limit: ChatFocus) => ({
            content: [{ type: "text" as const, text: limitText(limit) }],
            isError: true,
            _meta: { [DETAIL_META]: {}, [READS_META]: NO_READS, [FAILURE_META]: "outside-limit" },
          });
          const before = caller.limit?.() ?? null;
          if (before !== null && !toolAllowed(before, tool.name, args, dayOf.format(now()))) {
            return withheld(before);
          }
          const { result, detail, reads, failure } = await runTool(tool, args);
          // The limit is read again after each check: « Limiter » turned on
          // while the answer was read still holds it back.
          let checked: string | null = null;
          for (;;) {
            const limit = caller.limit?.() ?? null;
            if (limit === null || JSON.stringify(limit) === checked) break;
            if (
              !toolAllowed(limit, tool.name, args, dayOf.format(now())) ||
              !(await withinLimit(limit, reads, limitLookups))
            ) {
              return withheld(limit);
            }
            checked = JSON.stringify(limit);
          }
          return {
            ...result,
            _meta: { [DETAIL_META]: detail, [READS_META]: reads, [FAILURE_META]: failure },
          };
        },
      );
    }

    // Every request the agent has open, by id: a reused id is refused, so each
    // answer leaving matches one request, and a tool's answer is always checked.
    const open = new Set<RequestId>();
    const calls = new Map<
      RequestId,
      { tool: string; startedAt: number; generation: number; identity: ChatCallIdentity }
    >();
    /** A call the edge answers itself, before or after it ran: nothing of Sondine in it. */
    const empty = (
      tool: string,
      startedAt: number,
      identity: ChatCallIdentity,
      outcome: "error" | "refused",
      failure: ChatToolFailure,
    ): CallReport => ({
      tool,
      startedAt,
      outcome,
      detail: {},
      bytes: 0,
      reads: NO_READS,
      failure,
      call: identity,
    });
    const transport = carry({
      inbound(message): PolicyReply | null {
        if (isJSONRPCNotification(message)) {
          // A cancelled call gets no answer: its slot frees now.
          if (message.method === "notifications/cancelled") {
            const id = (message.params as { requestId?: RequestId } | undefined)?.requestId;
            if (id !== undefined && calls.delete(id)) open.delete(id);
          }
          return null;
        }
        if (!isJSONRPCRequest(message)) return null;
        if (open.has(message.id)) {
          return {
            reply: requestError(message.id, "This request id is already in use."),
            thenClose: false,
          };
        }
        if (message.method !== "tools/call") {
          open.add(message.id);
          return null;
        }
        const requested = (message.params as { name?: unknown } | undefined)?.name;
        // Only names Sondine offers reach the log: anything else is just "unknown".
        const name = toolNames.has(String(requested)) ? String(requested) : UNKNOWN_TOOL;
        const startedAt = now();
        const identity = identityOf(message.params);
        if (!caller.stillAllowed()) {
          caller.record(empty(name, startedAt, identity, "refused", "error"));
          return { reply: toolError(message.id, caller.endedText), thenClose: true };
        }
        if (calls.size >= MAX_CALLS_IN_FLIGHT) {
          // Not logged for an outside agent (nothing ran); a discussion says why its read failed.
          if (caller.kind === "discussion") {
            caller.record(empty(name, startedAt, identity, "refused", "busy"));
          }
          return { reply: toolError(message.id, BUSY_TEXT), thenClose: false };
        }
        open.add(message.id);
        calls.set(message.id, {
          tool: name,
          startedAt,
          generation: access.contentGeneration(),
          identity,
        });
        return null;
      },
      outbound(message): PolicyReply {
        if (!isJSONRPCResultResponse(message) && !isJSONRPCErrorResponse(message)) {
          return { reply: message, thenClose: false };
        }
        const id = message.id;
        if (id === undefined) return { reply: message, thenClose: false };
        open.delete(id);
        const call = calls.get(id);
        if (call === undefined) return { reply: message, thenClose: false };
        calls.delete(id);
        if (!caller.stillAllowed()) {
          caller.record(empty(call.tool, call.startedAt, call.identity, "refused", "error"));
          return { reply: toolError(id, caller.endedText), thenClose: true };
        }
        if (access.contentGeneration() !== call.generation) {
          caller.record(empty(call.tool, call.startedAt, call.identity, "error", "changed"));
          return { reply: toolError(id, DELETED_TEXT), thenClose: false };
        }
        if (isJSONRPCErrorResponse(message)) {
          caller.record(empty(call.tool, call.startedAt, call.identity, "error", "error"));
          return { reply: message, thenClose: false };
        }
        const { _meta: meta, ...rest } = message.result as Record<string, unknown> & {
          _meta?: Record<string, unknown>;
        };
        const {
          [DETAIL_META]: carried,
          [READS_META]: carriedReads,
          [FAILURE_META]: carriedFailure,
          ...sdkMeta
        } = meta ?? {};
        const detail = (carried ?? {}) as AgentCallDetail;
        const reads = (carriedReads ?? NO_READS) as ChatReads;
        const failed = rest["isError"] === true;
        // An error without Sondine's reason is the SDK's: the arguments did not match the schema.
        const failure = failed ? ChatToolFailure.catch("invalid").parse(carriedFailure) : null;
        const result = Object.keys(sdkMeta).length === 0 ? rest : { ...rest, _meta: sdkMeta };
        const reply: JSONRPCMessage = { jsonrpc: "2.0", id, result };
        const bytes = Buffer.byteLength(JSON.stringify(result));
        caller.record({
          tool: call.tool,
          startedAt: call.startedAt,
          outcome: failed ? "error" : "ok",
          detail,
          bytes,
          reads,
          failure,
          call: call.identity,
        });
        return { reply, thenClose: false };
      },
    });
    if (caller.kind === "agent") sessions += 1;
    const unregister = register(() => void transport.close());
    transport.onclose = () => {
      if (caller.kind === "agent") sessions -= 1;
      unregister();
      log.info("agents.session-closed", { caller: caller.label, sessions });
    };
    transport.onerror = (error) =>
      log.warn("agents.session-error", { caller: caller.label, message: error.message });
    void mcp.connect(transport).catch((error: unknown) => {
      log.warn("agents.session-failed", {
        caller: caller.label,
        message: error instanceof Error ? error.message : String(error),
      });
      void transport.close();
    });
    log.info("agents.session-opened", { caller: caller.label, sessions });
  };

  const refuse = (socket: Socket, reason: HelloRefusal) => {
    log.info("agents.refused", { reason });
    socket.end(`${JSON.stringify({ ok: false, reason })}\n`);
    setTimeout(() => socket.destroy(), 1_000).unref();
  };

  const greet = (socket: Socket, line: string, rest: Buffer, listener: Server) => {
    // A hello that outlived its listener (access turned off meanwhile) opens nothing.
    if (server !== listener) return refuse(socket, "disabled");
    let token: unknown;
    try {
      const hello = JSON.parse(line) as { v?: unknown; token?: unknown };
      token = hello.v === 1 ? hello.token : undefined;
    } catch {
      token = undefined;
    }
    if (typeof token === "string" && CHAT_TOKEN_PATTERN.test(token)) {
      const hash = hashToken(token);
      const key = chat.lookup(hash);
      if (key === null) return refuse(socket, chat.enabled() ? "unknown" : "disabled");
      // Until the MCP transport exists, closing the session is closing the socket.
      let closer: () => void = () => void socket.destroy();
      const unregister = chat.registerSession(key.id, () => closer());
      // One session per discussion key.
      if (unregister === null) return refuse(socket, "busy");
      socket.write(`${JSON.stringify({ ok: true })}\n`);
      openSession(
        chatCaller(hash),
        (policy) => new SocketTransport(socket, rest, policy),
        (close) => {
          closer = close;
          return unregister;
        },
      );
      return;
    }
    if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) return refuse(socket, "bad-hello");
    if (!access.enabled()) return refuse(socket, "disabled");
    const agent = agentClientByTokenHash(db, hashToken(token));
    if (agent === null) return refuse(socket, "unknown");
    if (agent.revokedAtMs !== null) return refuse(socket, "revoked");
    socket.write(`${JSON.stringify({ ok: true })}\n`);
    openSession(
      agentCaller(agent.id),
      (policy) => new SocketTransport(socket, rest, policy),
      (close) => access.registerSession(agent.id, close),
    );
  };

  const accept = (socket: Socket, listener: Server) => {
    if (pendingHellos >= MAX_PENDING_HELLOS) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    pendingHellos += 1;
    let received = Buffer.alloc(0);
    let done = false;
    const finish = () => {
      if (done) return false;
      done = true;
      pendingHellos -= 1;
      clearTimeout(timer);
      socket.off("data", onData);
      return true;
    };
    const timer = setTimeout(() => {
      if (finish()) refuse(socket, "bad-hello");
    }, HELLO_TIMEOUT_MS);
    const onData = (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      const newline = received.indexOf(0x0a);
      if (newline === -1) {
        if (received.length > MAX_HELLO_BYTES && finish()) refuse(socket, "bad-hello");
        return;
      }
      if (!finish()) return;
      socket.pause();
      greet(
        socket,
        received.subarray(0, newline).toString("utf8"),
        received.subarray(newline + 1),
        listener,
      );
      socket.resume();
    };
    socket.on("data", onData);
    socket.on("error", () => {
      if (finish()) socket.destroy();
    });
    socket.on("close", () => finish());
  };

  // The local HTTP endpoint (ADR 063): what a confined CLI reaches instead
  // of starting the relay, whose App Sandbox cannot nest in Sondine's.
  // 127.0.0.1 only, a random port, open while a discussion holds a key; a
  // discussion's key in the Authorization header, the same caller and
  // checks as on the socket. No CORS, no browser: a request with an Origin
  // or another Host (DNS rebinding) is refused, and so is a large body.
  let http: { readonly server: HttpServer; readonly port: number } | null = null;
  /** One MCP session per discussion key, by its hash. */
  const httpSessions = new Map<string, WebStandardStreamableHTTPServerTransport>();

  const httpRefuse = (response: ServerResponse, status: number) => {
    response.writeHead(status, { connection: "close", "content-length": "0" }).end();
  };

  /** The request's body, or null when it is larger than one message may be. */
  const bodyOf = (request: IncomingMessage): Promise<Buffer | null> =>
    new Promise((resolve) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let over = false;
      request.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_INBOUND_BYTES) {
          over = true;
          request.resume();
          return;
        }
        if (!over) chunks.push(chunk);
      });
      request.on("end", () => resolve(over ? null : Buffer.concat(chunks)));
      request.on("error", () => resolve(null));
    });

  const httpSessionFor = (hash: Buffer, keyId: symbol) => {
    const id = hash.toString("hex");
    const known = httpSessions.get(id);
    if (known !== undefined) return known;
    const inner = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: true,
    });
    let closer: () => void = () => void inner.close();
    const unregister = chat.registerSession(keyId, () => closer());
    if (unregister === null) return null;
    httpSessions.set(id, inner);
    openSession(
      chatCaller(hash),
      (policy) => new PolicyTransport(inner, policy),
      (close) => {
        closer = close;
        return () => {
          unregister();
          httpSessions.delete(id);
        };
      },
    );
    return inner;
  };

  const handleHttp = async (request: IncomingMessage, response: ServerResponse, port: number) => {
    const host = request.headers.host;
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
      return httpRefuse(response, 403);
    if (request.headers.origin !== undefined) return httpRefuse(response, 403);
    if ((request.url ?? "").split("?")[0] !== "/mcp") return httpRefuse(response, 404);
    const token = /^Bearer (\S+)$/u.exec(request.headers.authorization ?? "")?.[1];
    // A key is compared by its SHA-256, never by its characters.
    const hash = token !== undefined && CHAT_TOKEN_PATTERN.test(token) ? hashToken(token) : null;
    const key = hash === null ? null : chat.lookup(hash);
    if (hash === null || key === null) return httpRefuse(response, 401);
    if (request.method !== "POST" && request.method !== "DELETE") return httpRefuse(response, 405);
    const body = await bodyOf(request);
    if (body === null) return httpRefuse(response, 413);
    const transport = httpSessionFor(hash, key.id);
    if (transport === null) return httpRefuse(response, 409);
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (typeof value === "string") headers.set(name, value);
    }
    const answer = await transport.handleRequest(
      new Request(`http://127.0.0.1:${port}/mcp`, {
        method: request.method,
        headers,
        ...(request.method === "POST" ? { body: new Uint8Array(body) } : {}),
      }),
    );
    response.writeHead(answer.status, Object.fromEntries(answer.headers.entries()));
    response.end(Buffer.from(await answer.arrayBuffer()));
  };

  const startHttp = async () => {
    if (http !== null) return;
    const server = createHttpServer();
    server.maxHeadersCount = 32;
    server.headersTimeout = 10_000;
    server.requestTimeout = 60_000;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      // The loopback address only: never 0.0.0.0 or ::.
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const port = (server.address() as AddressInfo).port;
    server.on("request", (request: IncomingMessage, response: ServerResponse) => {
      handleHttp(request, response, port).catch((error: unknown) => {
        log.warn("agents.http-failed", {
          message: error instanceof Error ? error.message : String(error),
        });
        if (!response.headersSent) httpRefuse(response, 500);
      });
    });
    http = { server, port };
    chat.setEndpoint(`http://127.0.0.1:${port}/mcp`);
    log.info("agents.http-listening", {});
  };

  const stopHttp = async () => {
    const current = http;
    http = null;
    chat.setEndpoint(null);
    for (const transport of httpSessions.values()) void transport.close();
    httpSessions.clear();
    if (current === null) return;
    current.server.closeAllConnections();
    await new Promise<void>((resolve) => current.server.close(() => resolve()));
    log.info("agents.http-stopped", {});
  };

  /**
   * Open while a discussion holds a key, or a confined CLI given its port
   * still runs (its key may be gone, its process not yet): closed after both.
   */
  const followHttp = () =>
    serially(async () => {
      // A change heard after the app's stop reopens nothing.
      if (stopped) return;
      if (chat.count() > 0 || chat.endpointHolds() > 0) await startHttp();
      else await stopHttp();
    }).catch((error: unknown) => {
      log.error("agents.http-listen-failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    });

  /** Agent access is on, or a discussion holds a key. */
  const wanted = () => access.enabled() || chat.count() > 0;

  const start = () =>
    serially(async () => {
      if (stopped || server !== null || !wanted()) return;
      const next = await listenPrivate(socketPath, "agents", (socket, listener) =>
        accept(socket, listener),
      );
      if (next === null) return;
      server = next;
      access.setListening(true);
      chat.setListening(true);
      log.info("agents.listening", {});
    }).catch((error: unknown) => {
      log.error("agents.listen-failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    });

  const halt = async () => {
    const current = server;
    server = null;
    access.setListening(false);
    chat.setListening(false);
    access.closeSessions();
    // Hellos still waiting, and sessions still flushing: none outlives the listener.
    for (const socket of sockets) socket.destroy();
    if (current === null) return;
    await closePrivate(current, socketPath);
    log.info("agents.stopped", {});
  };

  /**
   * Core's exit (the layer's finalizer, its only caller). While core runs,
   * nothing else closes the endpoint under a hold: `followHttp` keeps it
   * until every hold is back.
   */
  const stop = () => {
    stopped = true;
    return serially(async () => {
      // Confined CLIs given the endpoint's port end first, and exit: closed
      // before, the port could be taken by another program they still reach.
      // Bounded (closeSessions): past it, core exits, which frees the port anyway.
      await chat.closeSessions();
      await stopHttp();
      await halt();
    });
  };

  /**
   * Listens or stops as `wanted` says. A stop asked for, then overtaken by a
   * new discussion key before its turn, does not run: the new key's relay
   * would find no socket.
   */
  const follow = () =>
    stopped
      ? Promise.resolve()
      : wanted()
        ? start()
        : serially(async () => {
            if (!stopped && !wanted()) await halt();
          });

  return {
    follow() {
      access.onEnabledChange((enabled) => {
        if (!enabled) access.closeSessions();
        void follow();
      });
      chat.onChange(() => {
        void follow();
        void followHttp();
      });
      if (wanted()) void start();
    },
    start,
    stop,
  };
}

export class AgentHost extends Context.Service<AgentHost, AgentHostHandle>()(
  "sondine/core/AgentHost",
) {}

export const agentHostLayer = Layer.effect(
  AgentHost,
  Effect.gen(function* () {
    const config = yield* CoreConfig;
    const host = makeAgentHost({
      socketPath: config.agentSocket,
      db: yield* Database,
      access: yield* AgentAccess,
      chat: yield* ChatKeys,
      services: yield* Api,
      usage: yield* UsageStatistics,
      appVersion: config.appVersion,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    host.follow();
    yield* Effect.addFinalizer(() => Effect.promise(() => host.stop()));
    return AgentHost.of(host);
  }),
);
