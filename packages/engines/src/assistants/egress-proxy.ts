import { createServer, type IncomingMessage, type Server } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";

// The only way out of a confined CLI (ADR 063): an HTTPS CONNECT proxy on
// 127.0.0.1 that opens a tunnel to the provider's own hosts, on port 443,
// and refuses everything else. The sandbox profile lets the CLI reach this
// Mac alone (confine.ts), and macOS's sandbox cannot filter by host name:
// the proxy does. It reads no content (the tunnel is TLS end to end), and
// logs nothing but a refused host.

export interface EgressProxy {
  /** `http://127.0.0.1:<port>`, for the CLI's `HTTPS_PROXY`. */
  readonly url: string;
  readonly close: () => Promise<void>;
}

export interface EgressProxyOptions {
  /** Host names the tunnel may reach, lower case, port 443 only. */
  readonly hosts: readonly string[];
  /** Called with a refused host (never a path, a header or a body). */
  readonly refused?: (host: string) => void;
  /** The port a tunnel may reach: 443, the providers' (another only in tests). */
  readonly port?: number;
}

/** `host:port` of a CONNECT request, or null when it is not one. */
export function tunnelTarget(
  target: string | undefined,
): { readonly host: string; readonly port: number } | null {
  const match = /^([a-z0-9.-]+):(\d{1,5})$/iu.exec(target ?? "");
  if (match === null) return null;
  return { host: match[1]!.toLowerCase(), port: Number(match[2]) };
}

export async function startEgressProxy(options: EgressProxyOptions): Promise<EgressProxy> {
  const allowed = new Set(options.hosts.map((host) => host.toLowerCase()));
  const port = options.port ?? 443;
  /** Tunnels outlive the server's own connections: ended with it. */
  const open = new Set<Socket>();
  const refuse = (socket: Socket, status: string, host: string) => {
    options.refused?.(host);
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };
  const server: Server = createServer((_request, response) => {
    // Only tunnels: a plain request would let the proxy read it.
    response.writeHead(405, { connection: "close" }).end();
  });
  server.on("connect", (request: IncomingMessage, client: Socket, head: Buffer) => {
    const target = tunnelTarget(request.url);
    if (target === null) return refuse(client, "400 Bad Request", "?");
    if (target.port !== port || !allowed.has(target.host)) {
      return refuse(client, "403 Forbidden", target.host);
    }
    open.add(client);
    const upstream = connect(target.port, target.host, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    const end = () => {
      upstream.destroy();
      client.destroy();
    };
    upstream.on("error", end);
    client.on("error", end);
    open.add(upstream);
    client.on("close", () => {
      upstream.destroy();
      open.delete(client);
      open.delete(upstream);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of open) socket.destroy();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
