import { createServer, type Server } from "node:net";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startEgressProxy, tunnelTarget, type EgressProxy } from "./egress-proxy.ts";

// The confined CLI's only way out (ADR 063): tunnels to the provider's hosts,
// nothing else, and only a refused host in the log.

let upstream: Server;
let upstreamPort = 0;
let proxy: EgressProxy;
const refused: string[] = [];

beforeAll(async () => {
  // An « API » that answers what it receives, in capitals.
  upstream = createServer((socket) =>
    socket.on("data", (data) => socket.write(data.toString().toUpperCase())),
  );
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  upstreamPort = (upstream.address() as AddressInfo).port;
  proxy = await startEgressProxy({
    hosts: ["localhost"],
    port: upstreamPort,
    refused: (host) => refused.push(host),
  });
});
afterAll(async () => {
  await proxy.close();
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
});

/** A CONNECT through the proxy: its status, and what came back through the tunnel. */
function tunnel(target: string): Promise<{ status: number; echo: string | null }> {
  const { port } = new URL(proxy.url);
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method: "CONNECT", path: target });
    req.on("connect", (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        resolve({ status: response.statusCode ?? 0, echo: null });
        return;
      }
      socket.once("data", (data) => {
        socket.destroy();
        resolve({ status: 200, echo: data.toString() });
      });
      socket.write("bonjour");
    });
    req.on("error", reject);
    req.end();
  });
}

describe("the egress proxy", () => {
  it("reads CONNECT targets, nothing else", () => {
    expect(tunnelTarget("api.anthropic.com:443")).toEqual({ host: "api.anthropic.com", port: 443 });
    expect(tunnelTarget("API.Anthropic.com:443")?.host).toBe("api.anthropic.com");
    expect(tunnelTarget("/v1/messages")).toBeNull();
    expect(tunnelTarget("evil.example:443/x")).toBeNull();
  });

  it("opens a tunnel to an allowed host", async () => {
    expect(await tunnel(`localhost:${upstreamPort}`)).toEqual({ status: 200, echo: "BONJOUR" });
  });

  it("refuses another host or port, and logs only the host", async () => {
    refused.length = 0;
    expect((await tunnel(`evil.example:${upstreamPort}`)).status).toBe(403);
    expect((await tunnel("localhost:22")).status).toBe(403);
    expect(refused).toEqual(["evil.example", "localhost"]);
  });

  it("refuses a plain request: it never reads one", async () => {
    const { port } = new URL(proxy.url);
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        { host: "127.0.0.1", port, path: "http://evil.example/x" },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(405);
  });
});
