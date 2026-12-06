import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ANTIGRAVITY_ASK_TOOLS, openAntigravitySession } from "./antigravity-ask.ts";
import { startAntigravityGate, type GateRefusal } from "./antigravity-gate.ts";
import type { AssistantEvent } from "./contract.ts";
import { antigravityConfinement } from "./confine.ts";
import { findExecutable } from "./processes.ts";

// « Demander » with Antigravity (ADR 063), whole, on the user's installed
// `agy`: Sondine's session, confined as the app confines it, behind the
// session's real gate, against a local imitation of Google's service (its
// model asks for Sondine's tool, then answers from it) and of Sondine's MCP
// server (it checks the session's key). Nothing reaches Google and no model
// runs. The run's keychains are an empty folder of the test's: `agy` reads
// an invented sign-in file the test writes in the run's home.
//
// `pnpm test:providers` sets SONDINE_PROVIDER_CHECK; `SONDINE_AGY` names the
// executable (else `agy` on the PATH).

const enabled = process.env["SONDINE_PROVIDER_CHECK"] === "1";
const MODEL = "gemini-3.8-flash";
const KEY = "SYNTHETIC-SESSION-KEY";
const TRANSCRIPT = "Transcription inventée : Alice va acheter un vélo cargo rouge.";

interface Seen {
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

/** What the imitation's model does with a request: the test's scenario. */
type Model = "sondine" | "other-server" | "other-tool" | "stall";

const signIn = () =>
  JSON.stringify({
    token: {
      access_token: "ya29.SYNTHETIC-VALID",
      token_type: "Bearer",
      refresh_token: "1//SYNTHETIC-REFRESH",
      expiry: new Date(Date.now() + 3_600_000).toISOString(),
      expires_in: 3600,
    },
    auth_method: "consumer",
    id_token_email: "someone@example.com",
  });

const sse = (parts: unknown[]) =>
  `data: ${JSON.stringify({
    response: {
      candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
    },
  })}\r\n\r\n`;

describe.skipIf(!enabled || process.platform !== "darwin")(
  "agy CLI: « Demander », confined, behind the session's gate (ADR 063)",
  { timeout: 120_000 },
  () => {
    let root = "";
    let executable = "";
    let google: Server;
    let sondine: Server;
    let upstream = "";
    let mcpUrl = "";
    let model: Model = "sondine";
    const generations: Seen[] = [];
    const mcp: { auth: string | undefined; method: string; name: string | null }[] = [];
    const refusals: GateRefusal[] = [];
    /** The MCP session the imitation of Sondine's endpoint holds open, and how many it opened. */
    let session: string | null = null;
    let sessions = 0;

    beforeAll(async () => {
      root = mkdtempSync(join(tmpdir(), "sondine-agy-ask-"));
      mkdirSync(join(root, "keychains"));
      mkdirSync(join(root, "runs"), { mode: 0o700 });
      mkdirSync(join(root, "work"));
      executable =
        process.env["SONDINE_AGY"] ??
        (await findExecutable("agy", { PATH: process.env["PATH"] ?? "" })) ??
        "";
      google = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          const url = request.url ?? "";
          const body = Buffer.concat(chunks).toString("utf8");
          const json = (value: unknown) => {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify(value));
          };
          if (url === "/oauth2/v2/userinfo") return json({ id: "0", email: "someone@example.com" });
          if (url.startsWith("/v1internal:loadCodeAssist")) {
            return json({ currentTier: { id: "standard-tier" }, cloudaicompanionProject: "p" });
          }
          if (url.startsWith("/v1internal:fetchAvailableModels")) {
            return json({
              models: {
                [MODEL]: {
                  displayName: "Imitation",
                  maxTokens: 200_000,
                  maxOutputTokens: 8_192,
                  quotaInfo: { remainingFraction: 1 },
                  model: "MODEL_PLACEHOLDER_M26",
                  apiProvider: "API_PROVIDER_GOOGLE_GEMINI",
                  modelProvider: "MODEL_PROVIDER_GOOGLE",
                },
              },
              defaultAgentModelId: MODEL,
              agentModelSorts: [
                { displayName: "I", groups: [{ displayName: "I", modelIds: [MODEL] }] },
              ],
            });
          }
          // The flags Google's service sends that turn MCP's tools on (a real pass, 2026-12-05).
          if (url.startsWith("/v1internal:listExperiments")) {
            return json({
              flags: [
                "mcp-lazy-load-tools",
                "enable-customization-kind-mcp",
                "enable-mcp-non-blocking-turn-load",
                "enable-mcp-plugin-auth",
              ].map((name) => ({ name, boolValue: true })),
            });
          }
          if (!url.startsWith("/v1internal:streamGenerateContent")) return json({});
          generations.push({ url, headers: request.headers, body });
          if (model === "stall") return;
          const answered = body.includes("functionResponse");
          response.writeHead(200, { "content-type": "text/event-stream" });
          if (answered) return response.end(sse([{ text: "Alice va acheter un vélo cargo." }]));
          const call = (server: string, tool: string) =>
            sse([
              {
                functionCall: {
                  name: "call_mcp_tool",
                  args: { ServerName: server, ToolName: tool, Arguments: { text: "vélo" } },
                },
              },
            ]);
          response.end(
            model === "other-server"
              ? call("other", "search_transcripts")
              : model === "other-tool"
                ? call("sondine", "delete_everything")
                : call("sondine", "search_transcripts"),
          );
        });
      });
      await new Promise<void>((done) => google.listen(0, "127.0.0.1", done));
      upstream = `http://127.0.0.1:${(google.address() as AddressInfo).port}`;
      sondine = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          const auth = request.headers.authorization;
          // As Sondine's endpoint: one MCP session per key, closed by DELETE.
          if (request.method === "DELETE") {
            mcp.push({ auth, method: "DELETE", name: null });
            if (request.headers["mcp-session-id"] === session) session = null;
            response.writeHead(200).end();
            return;
          }
          if (request.method !== "POST") {
            response.writeHead(405).end();
            return;
          }
          const message = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
            id?: number;
            method?: string;
            params?: { name?: string };
          };
          mcp.push({ auth, method: message.method ?? "", name: message.params?.name ?? null });
          if (auth !== `Bearer ${KEY}`) {
            response.writeHead(401).end();
            return;
          }
          if (message.id === undefined) {
            response.writeHead(202).end();
            return;
          }
          const reply = (result: unknown) => {
            response.writeHead(200, {
              "content-type": "application/json",
              ...(session === null ? {} : { "mcp-session-id": session }),
            });
            response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
          };
          if (message.method === "initialize") {
            // A second initialize while a session lasts is refused, as Sondine refuses it.
            if (session !== null) {
              response.writeHead(400, { "content-type": "application/json" });
              response.end(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: null,
                  error: { code: -32600, message: "Invalid Request: Server already initialized" },
                }),
              );
              return;
            }
            sessions += 1;
            session = `session-${sessions}`;
            return reply({
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "sondine", version: "0" },
            });
          }
          if (message.method === "tools/list") {
            return reply({
              tools: [
                {
                  name: "search_transcripts",
                  description: "Searches the transcripts.",
                  inputSchema: {
                    type: "object",
                    properties: { text: { type: "string" } },
                    required: ["text"],
                  },
                },
              ],
            });
          }
          if (message.method === "tools/call") {
            return reply({ content: [{ type: "text", text: TRANSCRIPT }] });
          }
          return reply({});
        });
      });
      await new Promise<void>((done) => sondine.listen(0, "127.0.0.1", done));
      mcpUrl = `http://127.0.0.1:${(sondine.address() as AddressInfo).port}/mcp`;
    });
    afterAll(async () => {
      await new Promise((done) => google.close(done));
      await new Promise((done) => sondine.close(done));
      rmSync(root, { recursive: true, force: true });
    });

    /** A session as the app opens one, its events gathered. */
    const open = (interruptGraceMs?: number) => {
      const events: AssistantEvent[] = [];
      const session = openAntigravitySession(
        {
          ...(interruptGraceMs === undefined ? {} : { interruptGraceMs }),
          locate: async () => ({
            executable,
            env: { PATH: "/usr/bin:/bin", HOME: join(root, "user-home"), USER: "sondine" },
          }),
          confine: (target) => {
            const confinement = antigravityConfinement({
              gate: () =>
                startAntigravityGate({
                  allowedTools: ANTIGRAVITY_ASK_TOOLS,
                  upstream,
                  relayUpstream: () => upstream,
                  mcp: target,
                  refused: (reason) => refusals.push(reason),
                }),
              keychains: join(root, "keychains"),
              parent: join(root, "runs"),
            });
            return async (command) => {
              const run = await confinement(command);
              const folder = join(run.env["HOME"] ?? "", ".gemini", "antigravity-cli");
              mkdirSync(folder, { recursive: true });
              writeFileSync(join(folder, "antigravity-oauth-token"), signIn(), { mode: 0o600 });
              return run;
            };
          },
        },
        {
          model: MODEL,
          effort: null,
          instructions: "Answer from Sondine's tools.",
          tools: {
            server: { kind: "http", name: "sondine", url: mcpUrl, key: KEY },
            names: ["search_transcripts"],
          },
          workingDirectory: join(root, "work"),
        },
        (event) => events.push(event),
      );
      const turn = (text: string) =>
        new Promise<void>((done) => {
          const before = events.length;
          const wait = setInterval(() => {
            if (
              events
                .slice(before)
                .some((event) => ["turn-ended", "turn-failed", "failed"].includes(event.type))
            ) {
              clearInterval(wait);
              done();
            }
          }, 50);
          session.send(text);
        });
      return { session, events, turn };
    };

    it("answers from Sondine's tool, called through the gate with the session's key, no other tool offered", async () => {
      model = "sondine";
      expect(executable).not.toBe("");
      const { session, events, turn } = open();
      try {
        await turn("Qu'a dit Alice sur le vélo ?");
        expect(events.map((event) => event.type)).toContain("tool-started");
        expect(events).toContainEqual(
          expect.objectContaining({ type: "tool-started", tool: "search_transcripts" }),
        );
        expect(events).toContainEqual({ type: "turn-ended", reason: "complete" });
        const text = events
          .filter((event) => event.type === "text")
          .map((event) => (event as { delta: string }).delta)
          .join("");
        expect(text).toContain("vélo cargo");
        // Sondine's server reached with the session's key alone, and called for the session's tool.
        expect(mcp.every((one) => one.auth === `Bearer ${KEY}`)).toBe(true);
        expect(mcp).toContainEqual({
          auth: `Bearer ${KEY}`,
          method: "tools/call",
          name: "search_transcripts",
        });
        // Every request offered Antigravity's MCP tools alone, and the schema in the prompt.
        for (const generation of generations) {
          const body = JSON.parse(generation.body) as {
            request: {
              systemInstruction: { parts: { text: string }[] };
              tools: { functionDeclarations?: { name: string }[] }[];
            };
          };
          const tools = body.request.tools.flatMap((tool) =>
            (tool.functionDeclarations ?? []).map((one) => one.name),
          );
          expect(tools.every((tool) => ANTIGRAVITY_ASK_TOOLS.has(tool))).toBe(true);
          expect(body.request.systemInstruction.parts.map((part) => part.text).join("")).toContain(
            '"required":["text"]',
          );
          // An answer the gate reads comes plain.
          expect(generation.headers["accept-encoding"]).toBe("identity");
        }
        expect(refusals).not.toContain("call");
        expect(refusals).not.toContain("mcp");
      } finally {
        await session.close();
      }
      expect(readdirSync(join(root, "runs"))).toEqual([]);
    });

    it.each([
      ["another server's tool", "other-server" as const],
      ["a tool not the session's", "other-tool" as const],
    ])(
      "ends the model's answer at a call to %s: Sondine's server never asked",
      async (_what, which) => {
        model = which;
        mcp.length = 0;
        refusals.length = 0;
        const { session, events, turn } = open();
        try {
          await turn("Qu'a dit Alice sur le vélo ?");
          expect(refusals).toContain("call");
          expect(mcp.some((one) => one.method === "tools/call")).toBe(false);
          expect(events.some((event) => event.type === "tool-started")).toBe(false);
        } finally {
          await session.close();
        }
      },
    );

    it("stops a turn when asked, and resumes the discussion at the next message", async () => {
      model = "stall";
      generations.length = 0;
      mcp.length = 0;
      const { session, events, turn } = open();
      try {
        const first = turn("Premier message inventé.");
        await expect.poll(() => generations.length, { timeout: 30_000 }).toBeGreaterThan(0);
        session.interrupt();
        await first;
        expect(events).toContainEqual({ type: "turn-ended", reason: "interrupted" });
        model = "sondine";
        generations.length = 0;
        await turn("Second message inventé.");
        expect(events.at(-1)).toEqual({ type: "turn-ended", reason: "complete" });
        // The same conversation: the first message is in the second turn's request.
        expect(generations[0]?.body).toContain("Premier message invent");
        // Sondine's tool still answers the CLI started again: its MCP session renewed, not refused.
        expect(events.slice(-6)).toContainEqual(
          expect.objectContaining({ type: "tool-ended", ok: true }),
        );
      } finally {
        await session.close();
      }
    });

    it("resumes after a stop that had to kill the CLI, its MCP session left open: the gate closes it", async () => {
      model = "stall";
      generations.length = 0;
      mcp.length = 0;
      // SIGKILL right after SIGINT: the CLI never closes its MCP session.
      const { session, events, turn } = open(1);
      try {
        const first = turn("Premier message inventé.");
        await expect.poll(() => generations.length, { timeout: 30_000 }).toBeGreaterThan(0);
        session.interrupt();
        await first;
        expect(events).toContainEqual({ type: "turn-ended", reason: "interrupted" });
        model = "sondine";
        generations.length = 0;
        await turn("Second message inventé.");
        expect(events.at(-1)).toEqual({ type: "turn-ended", reason: "complete" });
        // The same conversation: the first message is in the second turn's request.
        expect(generations[0]?.body).toContain("Premier message invent");
        // Sondine's tool still answers the CLI started again: its MCP session renewed, not refused.
        expect(events.slice(-6)).toContainEqual(
          expect.objectContaining({ type: "tool-ended", ok: true }),
        );
      } finally {
        await session.close();
      }
    });
  },
);
