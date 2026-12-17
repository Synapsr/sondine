import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";

// The only way out of a confined CLI (ADR 063): an HTTPS CONNECT proxy on
// 127.0.0.1 that opens a tunnel to the provider's own hosts, on port 443,
// and refuses everything else. The sandbox profile lets the CLI reach this
// proxy's port alone (confine.ts), and macOS's sandbox cannot filter by host
// name: the proxy does. Each session gets a key of its own, revoked when it
// ends, so another program on the Mac cannot borrow the way out. Tunnels are
// bounded in number, in time to connect and in silence. It reads no content
// (the tunnel is TLS end to end), and reports a refusal as a fixed reason,
// never the host asked for: a host name can carry what was read.

export type EgressRefusal =
  /** A request that is not a CONNECT, or not one to `host:port`. */
  | "not-a-tunnel"
  /** No key, or one not issued or already revoked. */
  | "key"
  /** A host or a port not on the list. */
  | "host"
  /** Too many tunnels open, or waiting to connect. */
  | "busy"
  /** The host did not answer in time, or refused. */
  | "unreachable";

export interface EgressProxy {
  /** The port on 127.0.0.1, for the sandbox profile. */
  readonly port: number;
  /** A key for one session: the URL its CLI uses as `HTTPS_PROXY`, and its revocation. */
  readonly admit: () => { readonly url: string; readonly revoke: () => void };
  readonly close: () => Promise<void>;
}

export interface EgressLimits {
  /** Tunnels open at once, all sessions together. */
  readonly tunnels: number;
  /** CONNECT requests waiting for their host at once. */
  readonly pending: number;
  /** Time for the host to accept the connection. */
  readonly connectTimeoutMs: number;
  /** A tunnel silent both ways this long is closed (a streamed answer pings far more often). */
  readonly idleTimeoutMs: number;
  /**
   * Connections to the proxy at once, counted from the moment one opens,
   * before it says anything: tunnels, and those still sending their request.
   */
  readonly connections: number;
  /** Time for a new connection to send its whole CONNECT, key included. */
  readonly requestTimeoutMs: number;
}

export const EGRESS_LIMITS: EgressLimits = {
  tunnels: 32,
  pending: 8,
  connectTimeoutMs: 10_000,
  idleTimeoutMs: 5 * 60_000,
  connections: 48,
  requestTimeoutMs: 5_000,
};

export interface EgressProxyOptions {
  /** Host names the tunnel may reach, lower case, port 443 only. */
  readonly hosts: readonly string[];
  /** Called with each refusal's reason: never a host, a path, a header or a body. */
  readonly refused?: (reason: EgressRefusal) => void;
  /** The port a tunnel may reach: 443, the providers' (another only in tests). */
  readonly port?: number;
  readonly limits?: Partial<EgressLimits>;
}

/** The user name in a session's proxy URL; the key is its password. */
const USER = "sondine";

/** `host:port` of a CONNECT request, or null when it is not one. */
export function tunnelTarget(
  target: string | undefined,
): { readonly host: string; readonly port: number } | null {
  const match = /^([a-z0-9.-]+):(\d{1,5})$/iu.exec(target ?? "");
  if (match === null) return null;
  return { host: match[1]!.toLowerCase(), port: Number(match[2]) };
}

const digest = (key: string) => createHash("sha256").update(key).digest("hex");

/** The key a `Proxy-Authorization: Basic` header carries, or null. */
export function proxyKey(header: string | undefined): string | null {
  const match = /^Basic ([A-Za-z0-9+/=]+)$/u.exec(header ?? "");
  if (match === null) return null;
  const decoded = Buffer.from(match[1]!, "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  if (colon === -1 || decoded.slice(0, colon) !== USER) return null;
  return decoded.slice(colon + 1);
}

/**
 * How long a refused connection may take to read its answer: then it is
 * destroyed, so a client that keeps its half open holds no place.
 */
const REFUSAL_LINGER_MS = 1_000;

/** Sends a last answer, then destroys the socket once it is out, or after a moment at most. */
function answerAndClose(socket: Socket, answer: string): void {
  socket.end(answer, () => socket.destroy());
  setTimeout(() => socket.destroy(), REFUSAL_LINGER_MS).unref();
}

export async function startEgressProxy(options: EgressProxyOptions): Promise<EgressProxy> {
  const allowed = new Set(options.hosts.map((host) => host.toLowerCase()));
  const port = options.port ?? 443;
  const limits = { ...EGRESS_LIMITS, ...options.limits };
  /** Each issued key's digest, with the tunnels it opened: revoking it closes them. */
  const keys = new Map<string, Set<Socket>>();
  let pending = 0;
  let tunnels = 0;
  /** Every connection to the proxy, from its first byte: counted, timed, ended with it. */
  const connections = new Set<Socket>();
  /** Those still sending their request, with the timer that ends them. */
  const unheard = new Map<Socket, NodeJS.Timeout>();
  const heard = (socket: Socket) => {
    clearTimeout(unheard.get(socket));
    unheard.delete(socket);
  };
  const refuse = (socket: Socket, status: string, reason: EgressRefusal) => {
    options.refused?.(reason);
    const challenge = reason === "key" ? `Proxy-Authenticate: Basic realm="${USER}"\r\n` : "";
    answerAndClose(
      socket,
      `HTTP/1.1 ${status}\r\n${challenge}Connection: close\r\nContent-Length: 0\r\n\r\n`,
    );
  };
  const server: Server = createServer((_request, response) => {
    // Only tunnels: a plain request would let the proxy read it.
    options.refused?.("not-a-tunnel");
    const socket = response.socket;
    response.writeHead(405, { connection: "close" }).end(() => socket?.destroy());
    if (socket !== null) setTimeout(() => socket.destroy(), REFUSAL_LINGER_MS).unref();
  });
  server.on("connection", (socket: Socket) => {
    if (connections.size >= limits.connections) {
      options.refused?.("busy");
      socket.destroy();
      return;
    }
    connections.add(socket);
    unheard.set(
      socket,
      setTimeout(() => {
        options.refused?.("not-a-tunnel");
        socket.destroy();
      }, limits.requestTimeoutMs),
    );
    socket.once("close", () => {
      heard(socket);
      connections.delete(socket);
    });
  });
  server.on("request", (request: IncomingMessage) => heard(request.socket));
  server.on("connect", (request: IncomingMessage, client: Socket, head: Buffer) => {
    heard(client);
    const target = tunnelTarget(request.url);
    if (target === null) return refuse(client, "400 Bad Request", "not-a-tunnel");
    const key = proxyKey(request.headers["proxy-authorization"]);
    const owned = key === null ? undefined : keys.get(digest(key));
    if (owned === undefined) return refuse(client, "407 Proxy Authentication Required", "key");
    if (target.port !== port || !allowed.has(target.host)) {
      return refuse(client, "403 Forbidden", "host");
    }
    if (pending >= limits.pending || tunnels >= limits.tunnels) {
      return refuse(client, "503 Service Unavailable", "busy");
    }
    pending += 1;
    tunnels += 1;
    owned.add(client);
    let connected = false;
    let ended = false;
    const upstream = connect(target.port, target.host);
    /** Closes the tunnel; before it opened, answers `status` first. */
    const end = (status?: string) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      if (!connected) pending -= 1;
      tunnels -= 1;
      owned.delete(client);
      upstream.destroy();
      if (status === undefined) client.destroy();
      else {
        options.refused?.("unreachable");
        answerAndClose(
          client,
          `HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
        );
      }
    };
    const timer = setTimeout(() => end("504 Gateway Timeout"), limits.connectTimeoutMs);
    upstream.once("connect", () => {
      clearTimeout(timer);
      connected = true;
      pending -= 1;
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
      // Silent both ways: each side's timer restarts with any byte on it.
      upstream.setTimeout(limits.idleTimeoutMs, () => end());
      client.setTimeout(limits.idleTimeoutMs, () => end());
    });
    upstream.on("error", () => end(connected ? undefined : "502 Bad Gateway"));
    upstream.on("close", () => end());
    client.on("error", () => end());
    client.on("close", () => end());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return {
    port: address.port,
    admit: () => {
      const key = randomBytes(32).toString("base64url");
      const id = digest(key);
      keys.set(id, new Set());
      return {
        url: `http://${USER}:${key}@127.0.0.1:${address.port}`,
        revoke: () => {
          for (const socket of keys.get(id) ?? []) socket.destroy();
          keys.delete(id);
        },
      };
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const sockets of keys.values()) for (const socket of sockets) socket.destroy();
        keys.clear();
        // Those still sending their request too, which no key holds.
        for (const socket of connections) socket.destroy();
        for (const timer of unheard.values()) clearTimeout(timer);
        unheard.clear();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * The proxy started at the first confined start and kept: a start that
 * failed is not kept, so the next confined start tries again.
 */
export function egressProxyOnDemand(start: () => Promise<EgressProxy>): {
  readonly get: () => Promise<EgressProxy>;
  readonly close: () => Promise<void>;
} {
  let proxy: Promise<EgressProxy> | null = null;
  return {
    get: () => {
      if (proxy === null) {
        const starting = start();
        proxy = starting;
        starting.catch(() => {
          if (proxy === starting) proxy = null;
        });
      }
      return proxy;
    },
    close: async () => {
      const open = proxy;
      proxy = null;
      await (await open?.catch(() => null))?.close();
    },
  };
}
