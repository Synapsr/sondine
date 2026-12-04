import { connect, createServer, type Server, type Socket } from "node:net";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  egressProxyOnDemand,
  proxyKey,
  startEgressProxy,
  tunnelTarget,
  type EgressProxy,
  type EgressRefusal,
  type EgressProxyOptions,
} from "./egress-proxy.ts";

// The confined CLI's only way out (ADR 063): tunnels to the provider's hosts
// for a session's key, nothing else, bounded; a refusal is a fixed reason.

let upstream: Server;
let upstreamPort = 0;
/** An « API » that never answers: a tunnel to it stays silent. */
let silent: Server;
let silentPort = 0;
const silentSockets = new Set<Socket>();
let proxy: EgressProxy;
const refused: EgressRefusal[] = [];

beforeAll(async () => {
  // An « API » that answers what it receives, in capitals.
  upstream = createServer((socket) =>
    socket.on("data", (data) => socket.write(data.toString().toUpperCase())),
  );
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  upstreamPort = (upstream.address() as AddressInfo).port;
  silent = createServer((socket) => {
    silentSockets.add(socket);
    socket.on("close", () => silentSockets.delete(socket));
  });
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  silentPort = (silent.address() as AddressInfo).port;
  proxy = await startEgressProxy({
    hosts: ["localhost"],
    port: upstreamPort,
    refused: (reason) => refused.push(reason),
  });
});
afterAll(async () => {
  await proxy.close();
  for (const socket of silentSockets) socket.destroy();
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
  await new Promise<void>((resolve) => silent.close(() => resolve()));
});

/** The `Proxy-Authorization` header of an admission's URL. */
function authorization(url: string): string {
  const { username, password } = new URL(url);
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
}

/** A CONNECT through a proxy: its status, the tunnel's socket, and what came back. */
function tunnel(
  through: EgressProxy,
  target: string,
  key: string | null,
  options: { readonly send?: string | null } = {},
): Promise<{ status: number; echo: string | null; socket: Socket | null }> {
  return new Promise((resolve, reject) => {
    const req = request({
      host: "127.0.0.1",
      port: through.port,
      method: "CONNECT",
      path: target,
      headers: key === null ? {} : { "proxy-authorization": authorization(key) },
    });
    req.on("connect", (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        resolve({ status: response.statusCode ?? 0, echo: null, socket: null });
        return;
      }
      const send = options.send === undefined ? "bonjour" : options.send;
      if (send === null) {
        resolve({ status: 200, echo: null, socket });
        return;
      }
      socket.once("data", (data) => {
        socket.destroy();
        resolve({ status: 200, echo: data.toString(), socket: null });
      });
      socket.write(send);
    });
    req.on("error", reject);
    req.end();
  });
}

const closed = (socket: Socket) =>
  new Promise<void>((resolve) => {
    if (socket.destroyed) resolve();
    else socket.once("close", () => resolve());
  });

async function withProxy(
  options: Partial<EgressProxyOptions>,
  run: (other: EgressProxy, reasons: EgressRefusal[]) => Promise<void>,
): Promise<void> {
  const reasons: EgressRefusal[] = [];
  const other = await startEgressProxy({
    hosts: ["localhost"],
    port: upstreamPort,
    refused: (reason) => reasons.push(reason),
    ...options,
  });
  try {
    await run(other, reasons);
  } finally {
    await other.close();
  }
}

describe("the egress proxy", () => {
  it("reads CONNECT targets and its own keys, nothing else", () => {
    expect(tunnelTarget("api.anthropic.com:443")).toEqual({ host: "api.anthropic.com", port: 443 });
    expect(tunnelTarget("API.Anthropic.com:443")?.host).toBe("api.anthropic.com");
    expect(tunnelTarget("/v1/messages")).toBeNull();
    expect(tunnelTarget("evil.example:443/x")).toBeNull();
    expect(proxyKey(authorization("http://sondine:abc@127.0.0.1:1"))).toBe("abc");
    expect(proxyKey(authorization("http://someone:abc@127.0.0.1:1"))).toBeNull();
    expect(proxyKey("Bearer abc")).toBeNull();
    expect(proxyKey(undefined)).toBeNull();
  });

  it("opens a tunnel to an allowed host, for a session's key", async () => {
    const admission = proxy.admit();
    expect(await tunnel(proxy, `localhost:${upstreamPort}`, admission.url)).toMatchObject({
      status: 200,
      echo: "BONJOUR",
    });
    admission.revoke();
  });

  it("refuses without a key, with a revoked one, or one made up: the reason, never the host", async () => {
    refused.length = 0;
    expect((await tunnel(proxy, `localhost:${upstreamPort}`, null)).status).toBe(407);
    const admission = proxy.admit();
    admission.revoke();
    expect((await tunnel(proxy, `localhost:${upstreamPort}`, admission.url)).status).toBe(407);
    const made = `http://sondine:${"A".repeat(43)}@127.0.0.1:${proxy.port}`;
    expect((await tunnel(proxy, `localhost:${upstreamPort}`, made)).status).toBe(407);
    expect(refused).toEqual(["key", "key", "key"]);
  });

  it("refuses another host or port, and reports only « host »", async () => {
    refused.length = 0;
    const admission = proxy.admit();
    expect((await tunnel(proxy, `evil.example:${upstreamPort}`, admission.url)).status).toBe(403);
    expect((await tunnel(proxy, "localhost:22", admission.url)).status).toBe(403);
    admission.revoke();
    expect(refused).toEqual(["host", "host"]);
    expect(JSON.stringify(refused)).not.toContain("evil");
  });

  it("closes a session's tunnels when its key is revoked", async () => {
    const admission = proxy.admit();
    const { socket } = await tunnel(proxy, `localhost:${upstreamPort}`, admission.url, {
      send: null,
    });
    expect(socket).not.toBeNull();
    admission.revoke();
    await closed(socket!);
    expect(socket!.destroyed).toBe(true);
  });

  it("refuses a plain request: it never reads one", async () => {
    refused.length = 0;
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        { host: "127.0.0.1", port: proxy.port, path: "http://evil.example/x" },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(405);
    expect(refused).toEqual(["not-a-tunnel"]);
  });

  it("opens no more tunnels than its limit, and frees a place when one closes", async () => {
    await withProxy({ limits: { tunnels: 1 } }, async (other, reasons) => {
      const admission = other.admit();
      const first = await tunnel(other, `localhost:${upstreamPort}`, admission.url, {
        send: null,
      });
      expect(first.status).toBe(200);
      expect((await tunnel(other, `localhost:${upstreamPort}`, admission.url)).status).toBe(503);
      expect(reasons).toEqual(["busy"]);
      first.socket!.destroy();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect((await tunnel(other, `localhost:${upstreamPort}`, admission.url)).status).toBe(200);
    });
  });

  it("lets no more tunnels wait for their host than its limit", async () => {
    // 10.255.255.1 drops the connection: the first CONNECT waits for it.
    await withProxy(
      { hosts: ["10.255.255.1"], port: 9, limits: { pending: 1, connectTimeoutMs: 2_000 } },
      async (other, reasons) => {
        const admission = other.admit();
        const waiting = tunnel(other, "10.255.255.1:9", admission.url);
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect((await tunnel(other, "10.255.255.1:9", admission.url)).status).toBe(503);
        expect(reasons).toEqual(["busy"]);
        // The first one gives up in time: no host, no tunnel.
        expect((await waiting).status).toBe(504);
        expect(reasons).toEqual(["busy", "unreachable"]);
      },
    );
  });

  it("closes a tunnel that stays silent", async () => {
    await withProxy(
      { hosts: ["localhost"], port: silentPort, limits: { idleTimeoutMs: 200 } },
      async (other) => {
        const admission = other.admit();
        const { socket } = await tunnel(other, `localhost:${silentPort}`, admission.url, {
          send: null,
        });
        const started = Date.now();
        await closed(socket!);
        expect(Date.now() - started).toBeLessThan(2_000);
      },
    );
  });

  it("bounds connections before they say anything, and ends those too slow to ask", async () => {
    await withProxy(
      { limits: { connections: 2, requestTimeoutMs: 300 } },
      async (other, reasons) => {
        // Five connections that never finish their CONNECT, and carry no key.
        const sockets = await Promise.all(
          Array.from(
            { length: 5 },
            () =>
              new Promise<Socket>((resolve) => {
                const socket = connect(other.port, "127.0.0.1", () => {
                  socket.write("CONNECT localhost:1 HTTP/1.1\r\n");
                  resolve(socket);
                });
                socket.on("error", () => undefined);
              }),
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(
          sockets.filter((socket) => !socket.destroyed && !socket.readableEnded).length,
        ).toBeLessThanOrEqual(2);
        expect(reasons.filter((reason) => reason === "busy").length).toBeGreaterThanOrEqual(3);
        // The two kept are ended once their time to ask is out.
        await Promise.all(sockets.map((socket) => closedOrEnded(socket)));
        expect(reasons.filter((reason) => reason === "not-a-tunnel").length).toBe(2);
      },
    );
  });

  it("ends, when it closes, the connections still asking", async () => {
    const other = await startEgressProxy({ hosts: [], limits: { requestTimeoutMs: 60_000 } });
    const socket = await new Promise<Socket>((resolve) => {
      const opened = connect(other.port, "127.0.0.1", () => {
        opened.write("CONNECT localhost:1 HTTP/1.1\r\n");
        resolve(opened);
      });
      opened.on("error", () => undefined);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const started = Date.now();
    await other.close();
    await closedOrEnded(socket);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("frees a refused connection's place, even when the client keeps its half open", async () => {
    await withProxy({ limits: { connections: 1 } }, async (other, reasons) => {
      // A whole CONNECT without a key, from a client that never ends its side.
      const refusedSocket = await new Promise<Socket>((resolve) => {
        const socket = connect({ port: other.port, host: "127.0.0.1", allowHalfOpen: true }, () => {
          socket.write(`CONNECT localhost:${upstreamPort} HTTP/1.1\r\nHost: x\r\n\r\n`);
          resolve(socket);
        });
        socket.on("error", () => undefined);
        socket.resume();
      });
      await closedOrEnded(refusedSocket);
      expect(reasons).toContain("key");
      // The client still holds its side open; the proxy has let go of it.
      expect(refusedSocket.destroyed).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 200));
      // Its place is free: a session's tunnel opens.
      const admission = other.admit();
      expect((await tunnel(other, `localhost:${upstreamPort}`, admission.url)).status).toBe(200);
      expect(reasons).not.toContain("busy");
      refusedSocket.destroy();
    });
  });

  it("starts again after a failed start, rather than keep the failure", async () => {
    let starts = 0;
    const lazy = egressProxyOnDemand(async () => {
      starts += 1;
      if (starts === 1) throw new Error("port taken");
      return await startEgressProxy({ hosts: [] });
    });
    await expect(lazy.get()).rejects.toThrow("port taken");
    const started = await lazy.get();
    expect(starts).toBe(2);
    expect(await lazy.get()).toBe(started);
    await lazy.close();
  });
});

/** A socket the other side closed or ended. */
function closedOrEnded(socket: Socket): Promise<void> {
  return new Promise((resolve) => {
    if (socket.destroyed || socket.readableEnded) return resolve();
    socket.once("close", () => resolve());
    socket.once("end", () => resolve());
    socket.resume();
  });
}
