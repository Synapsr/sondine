import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { request as httpsRequest } from "node:https";
import type { AddressInfo, Socket } from "node:net";
import { TLSSocket, createSecureContext } from "node:tls";
import { proxyKey } from "./egress-proxy.ts";

// Antigravity's gate (ADR 063): the one way out of a confined `agy`, one per
// pass, on 127.0.0.1, on a port and behind a path prefix of that pass's own.
// The CLI's whole service (`CLOUD_CODE_URL`) points here in plain HTTP, so
// the gate reads every request before it leaves: it lets through the paths a
// pass needs and nothing else, and every generation request only if the
// tools it declares to the model are all on the pass's list (the journal's
// `finish` and `manage_task`; none for detection). A request that offers another tool, or a
// server-side one (`googleSearch`, `codeExecution`), never reaches Google.
//
// Two other hosts are reached through it, as an HTTPS proxy with a key of
// the pass's: the sign-in's eligibility check (`www.googleapis.com`, `GET
// /oauth2/v2/userinfo`) and its renewal (`oauth2.googleapis.com`, `POST
// /token`). The gate answers them itself with a certificate made for the
// pass, which the CLI trusts through `SSL_CERT_FILE`, and relays those two
// requests alone. Every other host is refused.
//
// What crosses the gate stays in memory: the access token in each request's
// header, the refresh token and the new tokens in `/token`'s body and
// answer, the certificate's private key. Nothing of a request is written or
// logged; a refusal is reported as a fixed reason, never a path, a host, a
// header or a body.

/** Where the CLI's requests go: Antigravity's service (`agy acp --help`'s default). */
export const ANTIGRAVITY_UPSTREAM = "https://daily-cloudcode-pa.googleapis.com";

/**
 * The service's paths a pass asks, measured with agy 1.5.16 (a real pass
 * and `agy models`): its sign-in, its models, its quota, its experiments,
 * and generation. Not `writeTrajectoryAcls` nor any `record…` (refused, the
 * pass goes on, measured).
 */
export const ANTIGRAVITY_ROUTES: ReadonlySet<string> = new Set([
  "loadCodeAssist",
  "fetchAdminControls",
  "fetchAvailableModels",
  "fetchUserInfo",
  "retrieveUserQuotaSummary",
  "listExperiments",
  "streamGenerateContent",
  "generateContent",
]);

/** The paths that ask a model: their tools are checked. */
const GENERATION_ROUTES: ReadonlySet<string> = new Set([
  "streamGenerateContent",
  "generateContent",
]);

/**
 * The hosts reached through the gate's proxy, each with the requests it
 * relays (`METHOD /path`): the eligibility check, which blocks a pass when
 * refused (measured), and the sign-in's renewal.
 */
export const ANTIGRAVITY_RELAYS: Readonly<Record<string, readonly string[]>> = {
  "www.googleapis.com": ["GET /oauth2/v2/userinfo"],
  "oauth2.googleapis.com": ["POST /token"],
};

export type GateRefusal =
  /** A path outside the pass's prefix, or not on the list. */
  | "path"
  /** A generation request that declares a tool not on the pass's list, or one that cannot be read. */
  | "tools"
  /** A request too large to be one of the CLI's. */
  | "body"
  /** A CONNECT to a host not relayed, or not one to `host:443`. */
  | "host"
  /** A CONNECT without the pass's key. */
  | "key"
  /** The service did not answer. */
  | "unreachable";

export interface AntigravityGate {
  /** The port on 127.0.0.1, for the sandbox profile. */
  readonly port: number;
  /** `CLOUD_CODE_URL`: `http://127.0.0.1:<port>/<prefix>`. */
  readonly baseUrl: string;
  /** `HTTPS_PROXY`: `http://sondine:<key>@127.0.0.1:<port>`. */
  readonly proxyUrl: string;
  /** The certificate the CLI trusts for the relayed hosts (PEM, public): its key stays in memory. */
  readonly certificate: string;
  readonly close: () => Promise<void>;
}

export interface AntigravityGateOptions {
  /** The tool names a generation request may declare: the journal's `finish` and `manage_task`, or none. */
  readonly allowedTools: ReadonlySet<string>;
  /** Called with each refusal's fixed reason. */
  readonly refused?: (reason: GateRefusal) => void;
  /** The service (`ANTIGRAVITY_UPSTREAM`; a test's imitation otherwise). */
  readonly upstream?: string;
  /** Where a relayed host is reached (`https://<host>`; a test's imitation otherwise). */
  readonly relayUpstream?: (host: string) => string;
  /** The certificate and its key (`gateCertificate`; a test's otherwise). */
  readonly certificate?: () => Promise<{ readonly key: string; readonly cert: string }>;
  /**
   * Whether a generation request may go at all: not for detection, which
   * lists the models and asks none (a request declaring no tool is refused too).
   */
  readonly generation?: boolean;
  /** How long a request to Google may stay silent both ways before it is ended (`UPSTREAM_IDLE_MS`). */
  readonly upstreamIdleMs?: number;
}

/** A request to Google silent this long both ways is ended: a streamed answer speaks far more often. */
export const UPSTREAM_IDLE_MS = 5 * 60_000;

/** The largest request the gate reads: a long journal is far below. */
const MAX_BODY_BYTES = 16 * 1024 * 1024;

/** Headers never passed on: the hop's own, and the proxy's key. */
const HOP_HEADERS = new Set([
  "host",
  "connection",
  "proxy-connection",
  "proxy-authorization",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
]);

/** The proxy URL's user name; the key is its password (as `egress-proxy.ts`). */
const USER = "sondine";

/**
 * The tools a generation request declares to the model: each function's
 * name, and any other kind of tool by its key in angle brackets
 * (`<googleSearch>`), which no list allows. Throws when the body is not a
 * request the gate can read.
 */
export function declaredTools(body: unknown): string[] {
  if (typeof body !== "object" || body === null) throw new Error("not a request");
  const request = (body as Record<string, unknown>)["request"];
  if (typeof request !== "object" || request === null) throw new Error("not a request");
  const tools = (request as Record<string, unknown>)["tools"] ?? [];
  if (!Array.isArray(tools)) throw new Error("tools is not a list");
  const names: string[] = [];
  for (const tool of tools) {
    if (typeof tool !== "object" || tool === null) throw new Error("not a tool");
    for (const [kind, value] of Object.entries(tool)) {
      if (kind !== "functionDeclarations") {
        names.push(`<${kind}>`);
        continue;
      }
      if (!Array.isArray(value)) throw new Error("not a list of functions");
      for (const declaration of value) {
        const name = (declaration as Record<string, unknown> | null)?.["name"];
        names.push(typeof name === "string" ? name : "<unnamed>");
      }
    }
  }
  return names;
}

/**
 * A certificate for the relayed hosts and its key, made for one pass by
 * macOS's `openssl` and read from its output: the key is never written to a
 * file. Self-signed, it is its own authority: the CLI trusts it alone.
 */
export async function gateCertificate(): Promise<{ key: string; cert: string }> {
  const names = Object.keys(ANTIGRAVITY_RELAYS)
    .map((host) => `DNS:${host}`)
    .join(",");
  const output = await new Promise<string>((resolve, reject) => {
    execFile(
      "/usr/bin/openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        "/dev/stdout",
        "-out",
        "/dev/stdout",
        "-days",
        "1",
        "-subj",
        "/CN=Sondine",
        "-addext",
        `subjectAltName=${names}`,
        "-addext",
        "extendedKeyUsage=serverAuth",
      ],
      { timeout: 30_000, maxBuffer: 64 * 1024 },
      (error, stdout) => (error === null ? resolve(stdout) : reject(new Error("openssl failed"))),
    );
  });
  const block = (label: RegExp) =>
    new RegExp(
      `-----BEGIN ${label.source}-----[\\s\\S]+?-----END ${label.source}-----\\n?`,
      "u",
    ).exec(output)?.[0];
  const key = block(/(?:RSA )?PRIVATE KEY/u);
  const cert = block(/CERTIFICATE/u);
  if (key === undefined || cert === undefined) throw new Error("openssl gave no certificate");
  return { key, cert };
}

/** The headers passed on to the service: the request's own, without the hop's. */
function passedOn(headers: IncomingHttpHeaders, host: string): Record<string, string | string[]> {
  const kept: Record<string, string | string[]> = { host };
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined && !HOP_HEADERS.has(name)) kept[name] = value;
  }
  return kept;
}

/** Reads a request's body, up to the limit: null past it. */
function readBody(request: IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) over = true;
      else chunks.push(chunk);
    });
    request.on("end", () => resolve(over ? null : Buffer.concat(chunks)));
    request.on("error", () => resolve(null));
  });
}

/** The path of a request's target, or null when it cannot be read (`http://[`). */
function pathOf(target: string | undefined): { pathname: string; search: string } | null {
  try {
    const url = new URL(target ?? "/", "http://gate");
    return { pathname: url.pathname, search: url.search };
  } catch {
    return null;
  }
}

/**
 * Sends a request on to `base` and streams its answer back; never reads it.
 * The request to Google ends with the client's connection (the gate's
 * closing destroys those too), or after `idleMs` of silence.
 */
function relay(
  base: string,
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  body: Buffer,
  unreachable: () => void,
  idleMs: number,
): void {
  const target = new URL(base);
  const send = target.protocol === "https:" ? httpsRequest : httpRequest;
  const outgoing = send(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port === "" ? undefined : Number(target.port),
      method: request.method,
      path,
      headers: passedOn(request.headers, target.host),
    },
    (answer) => {
      response.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(response);
    },
  );
  // Silent both ways this long: ended, as the client is told.
  outgoing.setTimeout(idleMs, () => outgoing.destroy(new Error("idle")));
  // The CLI gone (a cancelled pass, its process ended): nothing more of it leaves.
  response.once("close", () => {
    if (!response.writableFinished) outgoing.destroy();
  });
  outgoing.on("error", () => {
    unreachable();
    if (response.destroyed) return;
    if (!response.headersSent) response.writeHead(502).end();
    else response.destroy();
  });
  outgoing.end(body);
}

const refuse = (response: ServerResponse, status: number) => {
  if (!response.headersSent && !response.destroyed) {
    response.writeHead(status, { connection: "close" }).end();
  }
};

export async function startAntigravityGate(
  options: AntigravityGateOptions,
): Promise<AntigravityGate> {
  const upstream = options.upstream ?? ANTIGRAVITY_UPSTREAM;
  const relayUpstream = options.relayUpstream ?? ((host: string) => `https://${host}`);
  const refused = (reason: GateRefusal) => options.refused?.(reason);
  // A prefix and a key of the pass's: another program on the Mac cannot use the gate.
  const prefix = `/${randomBytes(18).toString("base64url")}`;
  const key = randomBytes(32).toString("base64url");
  const { key: certificateKey, cert } = await (options.certificate ?? gateCertificate)();
  const context = createSecureContext({ key: certificateKey, cert });
  const sockets = new Set<Socket>();
  const idleMs = options.upstreamIdleMs ?? UPSTREAM_IDLE_MS;
  /** A handler that fails answers 400 and ends there: never an error that reaches core. */
  const guarded =
    (handle: (request: IncomingMessage, response: ServerResponse) => Promise<void>) =>
    (request: IncomingMessage, response: ServerResponse) => {
      handle(request, response).catch(() => {
        refused("path");
        refuse(response, 400);
      });
    };

  const service: Server = createServer(
    guarded(async (request, response) => {
      const url = pathOf(request.url);
      const route =
        url !== null && url.pathname.startsWith(`${prefix}/`)
          ? /^\/v1internal:([A-Za-z]+)$/u.exec(url.pathname.slice(prefix.length))?.[1]
          : undefined;
      if (
        url === null ||
        route === undefined ||
        !ANTIGRAVITY_ROUTES.has(route) ||
        request.method !== "POST" ||
        (GENERATION_ROUTES.has(route) && options.generation === false)
      ) {
        refused("path");
        return refuse(response, 403);
      }
      const body = await readBody(request);
      if (body === null) {
        refused("body");
        return refuse(response, 413);
      }
      if (GENERATION_ROUTES.has(route)) {
        let tools: string[];
        try {
          tools = declaredTools(JSON.parse(body.toString("utf8")));
        } catch {
          refused("tools");
          return refuse(response, 403);
        }
        if (tools.some((tool) => !options.allowedTools.has(tool))) {
          refused("tools");
          return refuse(response, 403);
        }
      }
      relay(
        upstream,
        request,
        response,
        `${url.pathname.slice(prefix.length)}${url.search}`,
        body,
        () => refused("unreachable"),
        idleMs,
      );
    }),
  );

  // The relayed hosts' requests, once their TLS is open: those listed alone.
  const relays = new Map<string, Server>();
  for (const [host, allowed] of Object.entries(ANTIGRAVITY_RELAYS)) {
    relays.set(
      host,
      createServer(
        guarded(async (request, response) => {
          const path = pathOf(request.url)?.pathname;
          if (path === undefined || !allowed.includes(`${request.method} ${path}`)) {
            refused("path");
            return refuse(response, 403);
          }
          const body = await readBody(request);
          if (body === null) {
            refused("body");
            return refuse(response, 413);
          }
          relay(
            relayUpstream(host),
            request,
            response,
            request.url ?? path,
            body,
            () => refused("unreachable"),
            idleMs,
          );
        }),
      ),
    );
  }

  service.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  service.on("connect", (request: IncomingMessage, client: Socket) => {
    const answer = (status: string) =>
      client.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if (proxyKey(request.headers["proxy-authorization"]) !== key) {
      refused("key");
      return answer("407 Proxy Authentication Required");
    }
    const match = /^([a-z0-9.-]+):443$/iu.exec(request.url ?? "");
    const host = match?.[1]?.toLowerCase();
    const server = host === undefined ? undefined : relays.get(host);
    if (server === undefined) {
      refused("host");
      return answer("403 Forbidden");
    }
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    const secure = new TLSSocket(client, {
      isServer: true,
      secureContext: context,
      ALPNProtocols: ["http/1.1"],
    });
    secure.on("error", () => secure.destroy());
    sockets.add(secure);
    secure.once("close", () => sockets.delete(secure));
    server.emit("connection", secure);
  });

  await new Promise<void>((resolve, reject) => {
    service.once("error", reject);
    service.listen(0, "127.0.0.1", () => {
      service.off("error", reject);
      resolve();
    });
  });
  // Once listening, an error of its own ends the gate's connections, never core.
  service.on("error", () => undefined);
  const port = (service.address() as AddressInfo).port;
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}${prefix}`,
    proxyUrl: `http://${USER}:${key}@127.0.0.1:${port}`,
    certificate: cert,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        sockets.clear();

        for (const server of relays.values()) server.closeAllConnections();
        service.closeAllConnections();
        service.close(() => resolve());
      }),
  };
}
