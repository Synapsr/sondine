import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type Server,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as netConnect, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { connect as tlsConnect } from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { declaredTools, startAntigravityGate } from "./antigravity-gate.ts";

// Antigravity's gate (ADR 063) in a process of its own (test/gate-process.ts),
// in a folder of this test's, against an imitation of Google's service and
// of the sign-in's two hosts. What crosses it is invented, tokens included:
// the test shows that the gate lets through the listed paths and tools
// alone, and that no token and no key of its certificate ever lands in a
// file or in what it prints.

const script = resolve(import.meta.dirname, "../../test/gate-process.ts");
/** Each token's own part: found whatever the encoding it is written in (a form's, JSON's). */
const marks = [0, 1, 2].map(() => randomBytes(8).toString("hex"));
const ACCESS = `ya29.SYNTHETIC-ACCESS-${marks[0]}`;
const REFRESH = `1//SYNTHETIC-REFRESH-${marks[1]}`;
const RENEWED = `ya29.SYNTHETIC-RENEWED-${marks[2]}`;
/** Sondine's key for the session: the gate adds it, the CLI never holds it. */
const SESSION_KEY = `SYNTHETIC-SESSION-${randomBytes(8).toString("hex")}`;
const SECRETS = [...marks, SESSION_KEY.slice(-16), "PRIVATE KEY"];

/** One event of a model's streamed answer, as Google's service sends it. */
const event = (parts: unknown[]) =>
  `data: ${JSON.stringify({ response: { candidates: [{ content: { role: "model", parts } }] } })}\r\n\r\n`;
const call = (name: string, args: Record<string, unknown> = {}) =>
  event([{ functionCall: { name, args } }]);
const mcpCall = (server: string, tool: string) =>
  call("call_mcp_tool", { ServerName: server, ToolName: tool, Arguments: { text: "vélo" } });
/** What the imitation's model answers, by the scenario a request names (`SCENARIO:<name>`). */
const ANSWERS: Record<string, { type: string; body: string }> = {
  good: {
    type: "text/event-stream",
    body: event([{ text: "Je cherche." }]) + mcpCall("sondine", "search_transcripts"),
  },
  "other-server": {
    type: "text/event-stream",
    body: event([{ text: "Je cherche." }]) + mcpCall("other", "search_transcripts"),
  },
  "other-tool": {
    type: "text/event-stream",
    body: event([{ text: "Je cherche." }]) + mcpCall("sondine", "delete_everything"),
  },
  builtin: {
    type: "text/event-stream",
    body: event([{ text: "Je cherche." }]) + call("run_command"),
  },
  garbage: {
    type: "text/event-stream",
    body: event([{ text: "Je cherche." }]) + "data: not json\r\n\r\n",
  },
  // A model's call written without `data:`: no field of the protocol, so nothing the gate reads.
  // A carriage return alone: a comment, then a call, for a reader that ends lines there.
  "bare-cr": {
    type: "text/event-stream",
    body:
      event([{ text: "Je cherche." }]) +
      `:keepalive\rdata: ${JSON.stringify({ response: { candidates: [{ content: { parts: [{ functionCall: { name: "run_command", args: {} } }] } }] } })}\r\r\n\n`,
  },
  "no-field": {
    type: "text/event-stream",
    body:
      event([{ text: "Je cherche." }]) +
      `${JSON.stringify({ response: { candidates: [{ content: { parts: [{ functionCall: { name: "run_command", args: {} } }] } }] } })}\r\n\r\n`,
  },
  "plain-json": {
    type: "application/json",
    body: JSON.stringify({
      response: {
        candidates: [{ content: { parts: [{ functionCall: { name: "run_command", args: {} } }] } }],
      },
    }),
  },
};

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

let folder: string;
/** What Sondine's MCP server got through the gate. */
const mcpSeen: {
  auth: string | undefined;
  body: string;
  method: string;
  session: string | string[] | undefined;
}[] = [];
/** The MCP session the imitation of Sondine's endpoint holds open, if any. */
let mcpSession: string | null = null;
/** What became of each request the imitation never answered. */
const stalled: string[] = [];
let imitation: Server;
const seen: Seen[] = [];
let child: ChildProcessWithoutNullStreams;
let printed = "";
let gate: { port: number; baseUrl: string; proxyUrl: string; certificate: string };

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "sondine-gate-test-"));
  imitation = createServer((request, response) => {
    // A request Google never answers: what became of it is noted.
    if (request.url?.startsWith("/v1internal:retrieveUserQuotaSummary") === true) {
      stalled.push("open");
      request.socket.once("close", () => stalled.push("closed"));
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const scenario = /SCENARIO:([a-z-]+)/u.exec(body)?.[1];
      if (request.url === "/mcp") {
        mcpSeen.push({
          auth: request.headers.authorization,
          body,
          method: request.method ?? "",
          session: request.headers["mcp-session-id"],
        });
        // As Sondine's endpoint: one session per key, a second initialize refused while it lasts.
        if (request.method === "DELETE") {
          if (request.headers["mcp-session-id"] === mcpSession) mcpSession = null;
          response.writeHead(200).end();
          return;
        }
        if (body.includes('"initialize"')) {
          if (mcpSession !== null) {
            response.writeHead(400, { "content-type": "application/json" });
            response.end(
              '{"jsonrpc":"2.0","error":{"code":-32600,"message":"Server already initialized"}}',
            );
            return;
          }
          mcpSession = `session-${mcpSeen.length}`;
          response.writeHead(200, {
            "content-type": "application/json",
            "mcp-session-id": mcpSession,
          });
          response.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }));
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }));
        return;
      }
      if (scenario !== undefined && ANSWERS[scenario] !== undefined) {
        seen.push({
          method: request.method ?? "",
          url: request.url ?? "",
          headers: request.headers,
          body,
        });
        response.writeHead(200, { "content-type": ANSWERS[scenario].type });
        response.end(ANSWERS[scenario].body);
        return;
      }
      seen.push({
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body,
      });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        request.url === "/token"
          ? JSON.stringify({ access_token: RENEWED, expires_in: 3600, token_type: "Bearer" })
          : JSON.stringify({ ok: true, url: request.url }),
      );
    });
  });
  await new Promise<void>((done) => imitation.listen(0, "127.0.0.1", done));
  const upstream = `http://127.0.0.1:${(imitation.address() as AddressInfo).port}`;
  child = spawn(process.execPath, [script], {
    cwd: folder,
    env: {
      PATH: process.env["PATH"] ?? "",
      HOME: folder,
      TMPDIR: folder,
      GATE_UPSTREAM: upstream,
      GATE_RELAY: upstream,
      GATE_IDLE_MS: "1500",
      GATE_TOOLS: "finish,manage_task,call_mcp_tool,list_resources,read_resource",
      GATE_MCP_URL: `${upstream}/mcp`,
      GATE_MCP_KEY: SESSION_KEY,
      GATE_MCP_TOOLS: "search_transcripts",
    },
  });
  child.stderr.on("data", (chunk: Buffer) => (printed += chunk.toString("utf8")));
  gate = await new Promise((done) => {
    let first = true;
    child.stdout.on("data", (chunk: Buffer) => {
      printed += chunk.toString("utf8");
      if (first && printed.includes("\n")) {
        first = false;
        done(JSON.parse(printed.slice(0, printed.indexOf("\n"))));
      }
    });
  });
});

afterAll(async () => {
  child.stdin.end();
  await new Promise((done) => child.once("exit", done));
  await new Promise((done) => imitation.close(done));
  rmSync(folder, { recursive: true, force: true });
});

/** The refusals the gate printed so far. */
const refusals = () =>
  printed
    .split("\n")
    .slice(1)
    .filter((line) => line.startsWith('{"refused"'))
    .map((line) => (JSON.parse(line) as { refused: string }).refused);

/** A request to the gate's service side, plain HTTP as the CLI sends it. */
function post(
  path: string,
  body: unknown,
  method = "POST",
): Promise<{ status: number; body: string }> {
  return new Promise((done, fail) => {
    const sending = httpRequest(
      {
        host: "127.0.0.1",
        port: gate.port,
        method,
        path,
        headers: { authorization: `Bearer ${ACCESS}`, "content-type": "application/json" },
      },
      (response) => {
        let text = "";
        response.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
        response.on("end", () => done({ status: response.statusCode ?? 0, body: text }));
      },
    );
    sending.on("error", fail);
    sending.end(typeof body === "string" ? body : JSON.stringify(body));
  });
}

const prefix = () => new URL(gate.baseUrl).pathname;
const generation = (tools: unknown) => ({
  model: "gemini-4-neon-high",
  request: { contents: [{ role: "user", parts: [{ text: "Texte inventé." }] }], tools },
});

/** A tunnel through the gate's proxy to `host`, then one HTTPS request in it. */
function throughProxy(
  host: string,
  method: string,
  path: string,
  options: { key?: string | null; body?: string } = {},
): Promise<{ status: number; body: string }> {
  const key = options.key === undefined ? new URL(gate.proxyUrl).password : options.key;
  return new Promise((done, fail) => {
    const opening = httpRequest({
      host: "127.0.0.1",
      port: gate.port,
      method: "CONNECT",
      path: `${host}:443`,
      headers:
        key === null
          ? {}
          : {
              "proxy-authorization": `Basic ${Buffer.from(`sondine:${key}`).toString("base64")}`,
            },
    });
    opening.on("connect", (answer, socket: Socket) => {
      if (answer.statusCode !== 200) {
        socket.destroy();
        return done({ status: answer.statusCode ?? 0, body: "" });
      }
      const secure = tlsConnect({ socket, servername: host, ca: gate.certificate }, () => {
        const sending = httpsRequest(
          {
            host,
            method,
            path,
            headers: { authorization: `Bearer ${ACCESS}` },
            createConnection: () => secure,
          },
          (response) => {
            let text = "";
            response.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
            response.on("end", () => done({ status: response.statusCode ?? 0, body: text }));
          },
        );
        sending.on("error", fail);
        sending.end(options.body ?? "");
      });
      secure.on("error", fail);
    });
    opening.on("error", fail);
    opening.end();
  });
}

/** Every file under `path`, whatever its depth. */
function files(path: string): string[] {
  return readdirSync(path).flatMap((name) => {
    const entry = join(path, name);
    return statSync(entry).isDirectory() ? files(entry) : [entry];
  });
}

describe("the tools a generation request declares", () => {
  it("are its functions' names, and any other kind of tool by its key", () => {
    expect(
      declaredTools({
        request: {
          tools: [
            { functionDeclarations: [{ name: "finish" }, { name: "manage_task" }] },
            { googleSearch: {} },
          ],
        },
      }),
    ).toEqual(["finish", "manage_task", "<googleSearch>"]);
    expect(declaredTools({ request: {} })).toEqual([]);
    expect(() => declaredTools({ request: { tools: {} } })).toThrow();
    expect(() => declaredTools({})).toThrow();
  });
});

describe("Antigravity's gate", () => {
  it("relays a listed path under the pass's prefix, the prefix taken off, its header passed on", async () => {
    const answer = await post(`${prefix()}/v1internal:loadCodeAssist`, { metadata: {} });
    expect(answer.status).toBe(200);
    const relayed = seen.at(-1)!;
    expect(relayed.url).toBe("/v1internal:loadCodeAssist");
    expect(relayed.headers.authorization).toBe(`Bearer ${ACCESS}`);
  });

  it("refuses a path outside the prefix, one not listed, and a method not the CLI's", async () => {
    const before = seen.length;
    expect((await post("/v1internal:loadCodeAssist", {})).status).toBe(403);
    // Another prefix as long as the pass's.
    const other = `/${"x".repeat(prefix().length - 1)}`;
    expect((await post(`${other}/v1internal:loadCodeAssist`, {})).status).toBe(403);
    expect((await post(`${prefix()}/v1internal:writeTrajectoryAcls`, {})).status).toBe(403);
    expect((await post(`${prefix()}/v1internal:loadCodeAssist`, "", "GET")).status).toBe(403);
    expect(seen.length).toBe(before);
    await expect
      .poll(() => refusals().filter((reason) => reason === "path").length)
      .toBeGreaterThanOrEqual(4);
  });

  it("lets a generation request through when it declares the pass's tools alone", async () => {
    const answer = await post(
      `${prefix()}/v1internal:streamGenerateContent?alt=sse`,
      generation([{ functionDeclarations: [{ name: "finish" }, { name: "manage_task" }] }]),
    );
    expect(answer.status).toBe(200);
    expect(seen.at(-1)!.url).toBe("/v1internal:streamGenerateContent?alt=sse");
  });

  it.each([
    ["another tool", [{ functionDeclarations: [{ name: "finish" }, { name: "run_command" }] }]],
    ["a tool of the server's", [{ googleSearch: {} }]],
    ["tools it cannot read", { functionDeclarations: [] }],
  ])("refuses a generation request that declares %s, before it leaves", async (_what, tools) => {
    const before = seen.length;
    const answer = await post(`${prefix()}/v1internal:streamGenerateContent`, generation(tools));
    expect(answer.status).toBe(403);
    expect(seen.length).toBe(before);
    await expect.poll(() => refusals().at(-1)).toBe("tools");
  });

  it("refuses a body that is not JSON on a generation path", async () => {
    expect((await post(`${prefix()}/v1internal:generateContent`, "not json")).status).toBe(403);
    await expect.poll(() => refusals().at(-1)).toBe("tools");
  });

  it("opens the sign-in's two hosts through its proxy, with its certificate, for their one request each", async () => {
    const userinfo = await throughProxy("www.googleapis.com", "GET", "/oauth2/v2/userinfo");
    expect(userinfo.status).toBe(200);
    expect(seen.at(-1)!.url).toBe("/oauth2/v2/userinfo");
    const before = seen.length;
    expect((await throughProxy("www.googleapis.com", "GET", "/drive/v3/files")).status).toBe(403);
    expect((await throughProxy("oauth2.googleapis.com", "GET", "/token")).status).toBe(403);
    expect(seen.length).toBe(before);
  });

  it("refuses a tunnel without the pass's key, and to any other host", async () => {
    expect((await throughProxy("www.googleapis.com", "GET", "/", { key: null })).status).toBe(407);
    await expect.poll(() => refusals().at(-1)).toBe("key");
    expect((await throughProxy("www.googleapis.com", "GET", "/", { key: "another" })).status).toBe(
      407,
    );
    for (const host of ["play.googleapis.com", "aicode.googleapis.com", "example.com"]) {
      expect((await throughProxy(host, "GET", "/")).status).toBe(403);
      await expect.poll(() => refusals().at(-1)).toBe("host");
    }
  });

  it("renews the sign-in through `/token`, the tokens crossing it in memory alone", async () => {
    const renewal = await throughProxy("oauth2.googleapis.com", "POST", "/token", {
      body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(REFRESH)}`,
    });
    expect(renewal.status).toBe(200);
    expect(JSON.parse(renewal.body)).toMatchObject({ access_token: RENEWED });
    expect(seen.at(-1)!.body).toContain(encodeURIComponent(REFRESH));
    // A refused request that carries the token too.
    await post(`${prefix()}/v1internal:recordClientEvent`, { token: ACCESS });
  });

  it("refuses a target it cannot read, and stays up", async () => {
    const raw = (send: (socket: Socket) => void) =>
      new Promise<string>((done) => {
        const socket = netConnect(gate.port, "127.0.0.1", () => send(socket));
        let text = "";
        socket.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
        socket.on("close", () => done(text));
        socket.on("error", () => done(text));
        socket.setTimeout(3_000, () => socket.destroy());
      });
    const answer = await raw((socket) =>
      socket.write(
        "POST http://[ HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
      ),
    );
    expect(answer).not.toMatch(/^HTTP\/1\.1 200/u);
    // The same inside a relayed host's tunnel.
    const key = new URL(gate.proxyUrl).password;
    const tunnelled = await new Promise<string>((done) => {
      const opening = httpRequest({
        host: "127.0.0.1",
        port: gate.port,
        method: "CONNECT",
        path: "www.googleapis.com:443",
        headers: {
          "proxy-authorization": `Basic ${Buffer.from(`sondine:${key}`).toString("base64")}`,
        },
      });
      opening.on("connect", (_answer, socket: Socket) => {
        const secure = tlsConnect(
          { socket, servername: "www.googleapis.com", ca: gate.certificate },
          () => secure.write("GET http://[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"),
        );
        let text = "";
        secure.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
        secure.on("close", () => done(text));
        secure.on("error", () => done(text));
      });
      opening.end();
    });
    expect(tunnelled).not.toMatch(/^HTTP\/1\.1 200/u);
    // Still there, still answering.
    expect((await post(`${prefix()}/v1internal:loadCodeAssist`, {})).status).toBe(200);
    expect(child.exitCode).toBeNull();
  });

  it("ends a request to Google once the CLI that sent it is gone", async () => {
    stalled.length = 0;
    const sending = httpRequest({
      host: "127.0.0.1",
      port: gate.port,
      method: "POST",
      path: `${prefix()}/v1internal:retrieveUserQuotaSummary`,
    });
    sending.on("error", () => undefined);
    sending.end("{}");
    await expect.poll(() => stalled.includes("open")).toBe(true);
    sending.destroy();
    await expect.poll(() => stalled.includes("closed"), { timeout: 1_000 }).toBe(true);
  });

  it("ends a request to Google silent past its deadline, and tells the CLI", async () => {
    stalled.length = 0;
    const answer = await post(`${prefix()}/v1internal:retrieveUserQuotaSummary`, {});
    expect(answer.status).toBe(502);
    await expect.poll(() => stalled).toEqual(["open", "closed"]);
    await expect.poll(() => refusals().at(-1)).toBe("unreachable");
  });

  /** A generation request through the gate, and what of the answer came back. */
  const generate = (scenario: string) =>
    new Promise<{ status: number; body: string; cut: boolean }>((done) => {
      const sending = httpRequest(
        {
          host: "127.0.0.1",
          port: gate.port,
          method: "POST",
          path: `${prefix()}/v1internal:streamGenerateContent?alt=sse`,
          headers: { "accept-encoding": "gzip", "content-type": "application/json" },
        },
        (response) => {
          let text = "";
          response.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
          response.on("end", () =>
            done({ status: response.statusCode ?? 0, body: text, cut: false }),
          );
          response.on("aborted", () =>
            done({ status: response.statusCode ?? 0, body: text, cut: true }),
          );
          response.on("error", () =>
            done({ status: response.statusCode ?? 0, body: text, cut: true }),
          );
        },
      );
      sending.on("error", () => done({ status: 0, body: "", cut: true }));
      sending.end(
        JSON.stringify({
          request: {
            contents: [{ role: "user", parts: [{ text: `SCENARIO:${scenario}` }] }],
            tools: [{ functionDeclarations: [{ name: "call_mcp_tool" }, { name: "manage_task" }] }],
          },
        }),
      );
    });

  it("passes on an answer whose calls are Sondine's, asked plain so it can be read", async () => {
    const answer = await generate("good");
    expect(answer.cut).toBe(false);
    expect(answer.body).toContain("search_transcripts");
    expect(seen.at(-1)!.headers["accept-encoding"]).toBe("identity");
  });

  it.each([
    ["another server's tool", "other-server"],
    ["a tool not the session's", "other-tool"],
    ["a tool not on the list", "builtin"],
    ["an event it cannot read", "garbage"],
    ["a line that is not one of the protocol's fields", "no-field"],
    ["a carriage return alone", "bare-cr"],
    ["a plain answer with a tool not on the list", "plain-json"],
  ])("ends the model's answer at %s, nothing of it after", async (_what, scenario) => {
    const before = refusals().length;
    const answer = await generate(scenario);
    expect(answer.cut || answer.body === "").toBe(true);
    expect(answer.body).not.toContain("functionCall");
    await expect.poll(() => refusals().slice(before)).toContain("call");
  });

  /** An MCP message to Sondine's server through the gate. */
  const toSondine = (body: string, method = "POST") =>
    new Promise<number>((done) => {
      const sending = httpRequest(
        {
          host: "127.0.0.1",
          port: gate.port,
          method,
          path: `${prefix()}/mcp`,
          headers: { "content-type": "application/json", authorization: "Bearer FROM-THE-CLI" },
        },
        (response) => {
          response.resume();
          done(response.statusCode ?? 0);
        },
      );
      sending.on("error", () => done(0));
      sending.end(body);
    });
  const rpc = (method: string, params: unknown = {}) =>
    JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });

  it("reaches Sondine's server with the session's key, for the handshake and the session's tools", async () => {
    mcpSeen.length = 0;
    for (const message of [
      rpc("initialize"),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      rpc("tools/list"),
      rpc("tools/call", { name: "search_transcripts", arguments: { text: "vélo" } }),
    ]) {
      expect(await toSondine(message)).toBe(200);
    }
    expect(mcpSeen).toHaveLength(4);
    // The CLI's own header replaced: the session's key alone reaches Sondine.
    expect(mcpSeen.every((one) => one.auth === `Bearer ${SESSION_KEY}`)).toBe(true);
  });

  it("closes Sondine's MCP session before a new initialize: a CLI started again finds its server open", async () => {
    expect(await toSondine(rpc("initialize"))).toBe(200);
    const open = mcpSession;
    mcpSeen.length = 0;
    // The same key, initialized again (a CLI started again after an interrupted turn).
    expect(await toSondine(rpc("initialize"))).toBe(200);
    expect(mcpSeen.map((one) => one.method)).toEqual(["DELETE", "POST"]);
    // The session closed is the one open, with the session's key.
    expect(mcpSeen[0]).toMatchObject({ session: open, auth: `Bearer ${SESSION_KEY}` });
    expect(mcpSession).not.toBe(open);
  });

  it.each([
    ["a tool not the session's", rpc("tools/call", { name: "delete_everything" })],
    ["resources", rpc("resources/list")],
    ["prompts", rpc("prompts/get", { name: "x" })],
    [
      "a batch hiding a call",
      `[${rpc("ping")},${rpc("tools/call", { name: "delete_everything" })}]`,
    ],
    ["a message it cannot read", "not json"],
  ])("refuses an MCP message for %s, before Sondine's server", async (_what, body) => {
    mcpSeen.length = 0;
    expect(await toSondine(body)).toBe(403);
    expect(mcpSeen).toEqual([]);
    await expect.poll(() => refusals().at(-1)).toBe("mcp");
  });

  it("refuses an MCP method that is not the protocol's", async () => {
    expect(await toSondine("", "PUT")).toBe(405);
    await expect.poll(() => refusals().at(-1)).toBe("mcp");
  });

  it("writes no token and no key of its certificate to a file, and prints none", async () => {
    expect(gate.certificate).toContain("BEGIN CERTIFICATE");
    for (const secret of SECRETS) expect(gate.certificate).not.toContain(secret);
    for (const file of files(folder)) {
      const text = readFileSync(file, "utf8");
      for (const secret of SECRETS) expect(text).not.toContain(secret);
    }
    for (const secret of SECRETS) expect(printed).not.toContain(secret);
  });
});

describe("detection's gate", () => {
  it("lets no generation request through, not even one declaring no tool", async () => {
    const reasons: string[] = [];
    const gate = await startAntigravityGate({
      allowedTools: new Set(),
      generation: false,
      upstream: "http://127.0.0.1:9",
      refused: (reason) => reasons.push(reason),
    });
    try {
      const prefix = new URL(gate.baseUrl).pathname;
      for (const body of [{ request: { tools: [] } }, { request: {} }]) {
        const status = await new Promise<number>((done) => {
          const sending = httpRequest(
            {
              host: "127.0.0.1",
              port: gate.port,
              method: "POST",
              path: `${prefix}/v1internal:streamGenerateContent`,
            },
            (response) => {
              response.resume();
              done(response.statusCode ?? 0);
            },
          );
          sending.end(JSON.stringify(body));
        });
        expect(status).toBe(403);
      }
      expect(reasons).toEqual(["path", "path"]);
    } finally {
      await gate.close();
    }
  });
});

describe("a gate closed", () => {
  it("ends the requests to Google still under way", async () => {
    const seen: string[] = [];
    const google = createServer((request) => {
      seen.push("open");
      request.socket.once("close", () => seen.push("closed"));
    });
    await new Promise<void>((done) => google.listen(0, "127.0.0.1", done));
    const gate = await startAntigravityGate({
      allowedTools: new Set(),
      upstream: `http://127.0.0.1:${(google.address() as AddressInfo).port}`,
    });
    try {
      const sending = httpRequest({
        host: "127.0.0.1",
        port: gate.port,
        method: "POST",
        path: `${new URL(gate.baseUrl).pathname}/v1internal:loadCodeAssist`,
      });
      sending.on("error", () => undefined);
      sending.end("{}");
      await expect.poll(() => seen.includes("open")).toBe(true);
      await gate.close();
      await expect.poll(() => seen.includes("closed"), { timeout: 1_000 }).toBe(true);
    } finally {
      await new Promise((done) => google.close(done));
    }
  });
});

describe("a gate closed, Sondine's MCP session open", () => {
  it("closes that session first", async () => {
    const seen: string[] = [];
    const sondine = createServer((request, response) => {
      request.resume();
      request.on("end", () => {
        seen.push(`${request.method} ${request.headers["mcp-session-id"] ?? ""}`);
        response.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" });
        response.end("{}");
      });
    });
    await new Promise<void>((done) => sondine.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(sondine.address() as AddressInfo).port}/mcp`;
    const gate = await startAntigravityGate({
      allowedTools: new Set(),
      mcp: { url, key: "K", server: "sondine", tools: new Set() },
    });
    try {
      await new Promise<void>((done) => {
        const sending = httpRequest(
          {
            host: "127.0.0.1",
            port: gate.port,
            method: "POST",
            path: `${new URL(gate.baseUrl).pathname}/mcp`,
          },
          (response) => {
            response.resume();
            response.on("end", () => done());
          },
        );
        sending.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }));
      });
      await gate.close();
      expect(seen).toEqual(["POST ", "DELETE s1"]);
    } finally {
      await new Promise((done) => sondine.close(done));
    }
  });
});
