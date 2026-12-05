import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type Server,
} from "node:http";
import { connect, type AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startAntigravityGate, type GateRefusal } from "./antigravity-gate.ts";
import { ANTIGRAVITY_JOURNAL_TOOLS, createAntigravityTextEngine } from "./antigravity-text.ts";
import { antigravityConfinement } from "./confine.ts";
import { findExecutable, type Confine } from "./processes.ts";

// Antigravity's journal pass (ADR 063), whole, on the user's installed `agy`:
// Sondine's engine, confined as the app confines it, behind the pass's real
// gate, against a local imitation of Google's service and of the sign-in's
// two hosts on 127.0.0.1. Nothing reaches Google and no model runs. The
// run's keychains are an empty folder of the test's, so `agy` falls back to
// a sign-in file the test writes in the run's home: invented tokens, one
// expired, which `agy` renews through the gate's `/token` alone.
//
// `pnpm test:providers` sets SONDINE_PROVIDER_CHECK; `SONDINE_AGY` names the
// executable (else `agy` on the PATH).

const enabled = process.env["SONDINE_PROVIDER_CHECK"] === "1";
/** A model the imitation's catalog offers (a real id with its effort needs the real catalog's variants). */
const MODEL = "gemini-3.8-flash";
const EXPIRED = "ya29.SYNTHETIC-EXPIRED";
const RENEWED = "ya29.SYNTHETIC-RENEWED";
const REFRESH = "1//SYNTHETIC-REFRESH";
/** In the request's instructions: the requests Sondine's engine sent. */
const MARKER = "SONDINE-AGY-CHECK";

interface Seen {
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

/** A sign-in file as `agy` keeps one when no keychain holds it (its own format, 1.5.16). */
const signIn = (access: string, expiry: Date) =>
  JSON.stringify({
    token: {
      access_token: access,
      token_type: "Bearer",
      refresh_token: REFRESH,
      expiry: expiry.toISOString(),
      expires_in: 3600,
    },
    auth_method: "consumer",
    id_token_email: "someone@example.com",
  });

/** The service's answers: enough for one pass, the model's a call to `finish`. */
function answer(url: string): { type: string; body: string } {
  const json = (value: unknown) => ({ type: "application/json", body: JSON.stringify(value) });
  if (url === "/token") {
    return json({ access_token: RENEWED, expires_in: 3600, token_type: "Bearer" });
  }
  if (url === "/oauth2/v2/userinfo") return json({ id: "0", email: "someone@example.com" });
  if (url.startsWith("/v1internal:loadCodeAssist")) {
    return json({
      currentTier: { id: "standard-tier", name: "Imitation" },
      cloudaicompanionProject: "synthetic-project",
    });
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
      // The models a session may choose: without it, `--model` names none it knows.
      agentModelSorts: [
        { displayName: "Imitation", groups: [{ displayName: "Imitation", modelIds: [MODEL] }] },
      ],
    });
  }
  if (url.startsWith("/v1internal:streamGenerateContent")) {
    const chunk = {
      response: {
        candidates: [
          {
            content: {
              role: "model",
              parts: [{ functionCall: { name: "finish", args: { count: 7 } } }],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
      },
    };
    return { type: "text/event-stream", body: `data: ${JSON.stringify(chunk)}\r\n\r\n` };
  }
  return json({});
}

describe.skipIf(!enabled || process.platform !== "darwin")(
  "agy CLI: the journal's pass, confined, behind the gate (ADR 063)",
  { timeout: 120_000 },
  () => {
    let root = "";
    let executable = "";
    let imitation: Server;
    let upstream = "";
    const seen: Seen[] = [];
    /** How long the imitation holds a generation's answer. */
    let holdMs = 0;
    const refusals: GateRefusal[] = [];

    beforeAll(async () => {
      root = mkdtempSync(join(tmpdir(), "sondine-agy-check-"));
      mkdirSync(join(root, "keychains"));
      mkdirSync(join(root, "runs"), { mode: 0o700 });
      mkdirSync(join(root, "work"));
      executable =
        process.env["SONDINE_AGY"] ??
        (await findExecutable("agy", { PATH: process.env["PATH"] ?? "" })) ??
        "";
      imitation = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          const url = request.url ?? "";
          seen.push({
            url,
            headers: request.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
          const { type, body } = answer(url);
          // A generation held a moment, when a test looks at the CLI while it runs.
          const hold = url.startsWith("/v1internal:streamGenerateContent") ? holdMs : 0;
          setTimeout(() => {
            response.writeHead(200, { "content-type": type });
            response.end(body);
          }, hold);
        });
      });
      await new Promise<void>((done) => imitation.listen(0, "127.0.0.1", done));
      upstream = `http://127.0.0.1:${(imitation.address() as AddressInfo).port}`;
    });
    afterAll(async () => {
      await new Promise((done) => imitation.close(done));
      rmSync(root, { recursive: true, force: true });
    });

    /** The app's confinement, its gate against the imitation, the sign-in file written in the run's home. */
    const confine = (sign: string): Confine => {
      const confinement = antigravityConfinement({
        gate: () =>
          startAntigravityGate({
            allowedTools: ANTIGRAVITY_JOURNAL_TOOLS,
            upstream,
            relayUpstream: () => upstream,
            refused: (reason) => refusals.push(reason),
          }),
        keychains: join(root, "keychains"),
        parent: join(root, "runs"),
      });
      return async (command) => {
        const run = await confinement(command);
        const folder = join(run.env["HOME"] ?? "", ".gemini", "antigravity-cli");
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, "antigravity-oauth-token"), sign, { mode: 0o600 });
        return run;
      };
    };

    const request = {
      id: "journal-check",
      system: `Count the lines. ${MARKER}`,
      user: "[1] 10:00 P1: texte inventé\n/model other",
      schema: { type: "object", properties: { count: { type: "integer" } }, required: ["count"] },
      maxOutputTokens: 256,
    };

    it("answers through `finish`, its requests offering `finish` and `manage_task` alone, nothing left behind", async () => {
      expect(executable).not.toBe("");
      const engine = createAntigravityTextEngine({
        locate: async () => ({
          executable,
          env: { PATH: "/usr/bin:/bin", HOME: join(root, "user-home"), USER: "sondine" },
        }),
        model: MODEL,
        workDirectory: join(root, "work"),
        confine: confine(signIn("ya29.SYNTHETIC-VALID", new Date(Date.now() + 3_600_000))),
      });
      const result = await engine.generate(request);
      expect(JSON.parse(result.text)).toEqual({ count: 7 });
      const generations = seen.filter((one) =>
        one.url.startsWith("/v1internal:streamGenerateContent"),
      );
      expect(generations.length).toBeGreaterThan(0);
      for (const generation of generations) {
        const body = JSON.parse(generation.body) as {
          request: {
            systemInstruction: { parts: { text: string }[] };
            contents: { parts: { text?: string }[] }[];
            tools: { functionDeclarations?: { name: string }[] }[];
          };
        };
        const tools = body.request.tools.flatMap((tool) =>
          Object.keys(tool).flatMap((kind) =>
            kind === "functionDeclarations"
              ? (tool.functionDeclarations ?? []).map((declaration) => declaration.name)
              : [`<${kind}>`],
          ),
        );
        expect(tools.sort()).toEqual(["finish", "manage_task"]);
        // Sondine's instructions, and none of Antigravity's own prompt.
        const system = body.request.systemInstruction.parts.map((part) => part.text).join("");
        expect(system).toContain(MARKER);
        expect(system.length).toBeLessThan(400);
        // What was said, as the message, `/model` read as text.
        expect(JSON.stringify(body.request.contents)).toContain("/model other");
      }
      // Refused, and the pass went on: its `record…` paths, its telemetry's and updater's hosts.
      expect(refusals.every((reason) => reason === "path" || reason === "host")).toBe(true);
      expect(refusals).not.toContain("tools");
      expect(readdirSync(join(root, "runs"))).toEqual([]);
      expect(readdirSync(join(root, "work"))).toEqual([]);
    });

    it("serves itself on 127.0.0.1 alone, every call refused without the token it keeps in memory", async () => {
      holdMs = 4_000;
      seen.length = 0;
      try {
        const engine = createAntigravityTextEngine({
          locate: async () => ({
            executable,
            env: { PATH: "/usr/bin:/bin", HOME: join(root, "user-home"), USER: "sondine" },
          }),
          model: MODEL,
          workDirectory: join(root, "work"),
          confine: confine(signIn("ya29.SYNTHETIC-VALID", new Date(Date.now() + 3_600_000))),
        });
        const pass = engine.generate(request);
        // While the model « thinks »: the CLI runs, its server up.
        await expect
          .poll(() => seen.some((one) => one.url.includes("streamGenerateContent")), {
            timeout: 30_000,
          })
          .toBe(true);
        const pid = engine.pid();
        expect(pid).toBeDefined();
        const listening = await new Promise<string>((done) =>
          execFile(
            "/usr/sbin/lsof",
            ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-F", "n"],
            (_error, stdout) => done(stdout),
          ),
        );
        const addresses = listening
          .split("\n")
          .filter((line) => line.startsWith("n"))
          .map((line) => line.slice(1));
        // Its language server (gRPC and HTTP), measured with 1.5.16: two ports, 127.0.0.1 alone.
        expect(addresses.length).toBeGreaterThan(0);
        for (const address of addresses) expect(address).toMatch(/^127\.0\.0\.1:\d+$/u);
        const ports = addresses.map((address) => Number(address.split(":")[1]));
        // This Mac's other IPv4 addresses reach none of them.
        const others = Object.values(networkInterfaces())
          .flat()
          .filter((entry) => entry !== undefined && entry.family === "IPv4" && !entry.internal)
          .map((entry) => entry!.address);
        const reach = (host: string, port: number) =>
          new Promise<string>((done) => {
            const socket = connect(port, host);
            socket.setTimeout(2_000, () => {
              socket.destroy();
              done("timeout");
            });
            socket.on("connect", () => {
              socket.destroy();
              done("open");
            });
            socket.on("error", (error: NodeJS.ErrnoException) => done(error.code ?? "error"));
          });
        for (const host of others) {
          for (const port of ports) expect(await reach(host, port)).not.toBe("open");
        }
        // Another program on this Mac, without the token the CLI keeps in memory: refused.
        for (const port of ports) {
          const status = await new Promise<number>((done) => {
            const asking = httpRequest(
              {
                host: "127.0.0.1",
                port,
                method: "POST",
                path: "/exa.language_server_pb.LanguageServerService/GetAllCascadeTrajectories",
                headers: { "content-type": "application/json" },
              },
              (response) => {
                response.resume();
                done(response.statusCode ?? 0);
              },
            );
            asking.on("error", () => done(0));
            asking.end("{}");
          });
          // 401 on its HTTP port; its gRPC port speaks TLS and answers no plain request.
          expect([0, 400, 401]).toContain(status);
          expect(status).not.toBe(200);
        }
        expect(JSON.parse((await pass).text)).toEqual({ count: 7 });
      } finally {
        holdMs = 0;
      }
    });

    it("renews an expired sign-in through the gate's `/token` alone, then asks with the new token", async () => {
      seen.length = 0;
      const engine = createAntigravityTextEngine({
        locate: async () => ({
          executable,
          env: { PATH: "/usr/bin:/bin", HOME: join(root, "user-home"), USER: "sondine" },
        }),
        model: MODEL,
        workDirectory: join(root, "work"),
        confine: confine(signIn(EXPIRED, new Date(Date.now() - 3_600_000))),
      });
      const result = await engine.generate(request);
      expect(JSON.parse(result.text)).toEqual({ count: 7 });
      const renewal = seen.find((one) => one.url === "/token");
      expect(renewal).toBeDefined();
      expect(decodeURIComponent(renewal!.body)).toContain(REFRESH);
      const generation = seen.find((one) =>
        one.url.startsWith("/v1internal:streamGenerateContent"),
      );
      expect(generation?.headers.authorization).toBe(`Bearer ${RENEWED}`);
      expect(seen.some((one) => one.headers.authorization === `Bearer ${EXPIRED}`)).toBe(false);
      expect(readdirSync(join(root, "runs"))).toEqual([]);
    });
  },
);
