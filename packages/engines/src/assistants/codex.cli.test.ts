import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import type { IncomingMessage } from "node:http";
import { createServer, type Server } from "node:https";
import {
  connect,
  createServer as createTcpServer,
  type Socket,
  type AddressInfo,
  type Server as TcpServer,
} from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { codexAuthFile, readCodexSignIn, refreshCodexSignIn } from "./codex.ts";
import { createCodexProvider } from "./codex-detect.ts";
import { codexConfinement } from "./confine.ts";
import { createCodexTextEngine } from "./codex-text.ts";
import { openCodexSession } from "./codex-ask.ts";
import {
  CODEX_ALLOWED_TOOLS,
  CODEX_ASK_NESTED,
  CODEX_ASK_OFFERED,
  CODEX_PROBES,
  checkCodexAsk,
  checkCodexTools,
  codexModelFingerprint,
  liveCodexCatalog,
  offeredTools,
  type CodexProbe,
} from "./codex-check.ts";
import { findExecutable, type Confine } from "./processes.ts";

// The tool-list proof for Codex (ADR 063): the user's installed `codex`,
// started by Sondine's journal engine with its locked arguments, confined as
// the app confines it, against a local imitation of ChatGPT's backend on
// 127.0.0.1. What the CLI would offer the model is the `tools` of the
// requests it sends; the test reads them. Nothing reaches OpenAI and no
// model runs: the CLI's throwaway CODEX_HOME holds a synthetic token, so the
// user's sign-in, configuration and history are never read or written.
// Traps (an MCP server and instructions in the user's configuration, an
// AGENTS.md in the folder) sit where the CLI would look: none may show.
//
// It also proves, on each version, that Codex still reads the throwaway
// sign-in in its own format (`codexAuthFile`): the format is Codex's own,
// not an interface it documents.
//
// The imitation serves Codex the real catalog of models, as ChatGPT sends
// it: a model's metadata adds tools (`apply_patch_tool_type`, `tool_mode`,
// `experimental_supported_tools`), so the check runs on what the user's
// account gets. It reads the catalog Codex keeps (`~/.codex/models_cache.json`,
// its `models` alone; SONDINE_CODEX_MODELS names another file) and checks its
// first model listed, the one Codex offers first.
//
// `pnpm test:providers` sets SONDINE_PROVIDER_CHECK; `SONDINE_CODEX` names
// the executable (else `codex` on the PATH).

const enabled = process.env["SONDINE_PROVIDER_CHECK"] === "1";
const CODEX = process.env["SONDINE_CODEX"] ?? "codex";
/** In the request's instructions: the requests Sondine's engine sent. */
const MARKER = "SONDINE-CODEX-CHECK";
/** What the imitation answers: the schema's one property. */
const SYNTHETIC = { count: 7 };

/** The catalog Codex keeps, its models alone (never its `identity`), or null. */
function catalog(): {
  models: { slug?: unknown; visibility?: unknown; priority?: unknown }[];
} | null {
  const file =
    process.env["SONDINE_CODEX_MODELS"] ?? join(homedir(), ".codex", "models_cache.json");
  try {
    const cached = JSON.parse(readFileSync(file, "utf8")) as { models?: unknown };
    return Array.isArray(cached.models) ? { models: cached.models } : null;
  } catch {
    return null;
  }
}

/** The model Codex offers first: listed, lowest priority. */
function firstModel(models: { slug?: unknown; visibility?: unknown; priority?: unknown }[]) {
  const listed = models
    .filter((model) => model.visibility === "list" && typeof model.slug === "string")
    .toSorted((a, b) => Number(a.priority ?? 99) - Number(b.priority ?? 99));
  return (listed[0]?.slug as string | undefined) ?? null;
}

/** macOS's own `openssl` (LibreSSL): RSA keys, which it encodes as rustls takes them. */
const openssl = (args: string[]) => execFileSync("/usr/bin/openssl", args, { stdio: "ignore" });

/**
 * A test authority, and a certificate it signed for 127.0.0.1, chatgpt.com
 * and auth.openai.com (trusted only where the test names the authority as
 * the roots), in `root`:
 * `ca.pem`, `server.key`, `server.pem`. Returns the path of a name there.
 */
function testAuthority(root: string): (name: string) => string {
  const tls = (name: string) => join(root, name);
  openssl([
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=Sondine Check CA",
    "-keyout",
    tls("ca.key"),
    "-out",
    tls("ca.pem"),
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign",
  ]);
  openssl([
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-subj",
    "/CN=127.0.0.1",
    "-keyout",
    tls("server.key"),
    "-out",
    tls("server.csr"),
  ]);
  writeFileSync(
    tls("server.ext"),
    "subjectAltName=IP:127.0.0.1,DNS:chatgpt.com,DNS:auth.openai.com\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n",
  );
  openssl([
    "x509",
    "-req",
    "-in",
    tls("server.csr"),
    "-CA",
    tls("ca.pem"),
    "-CAkey",
    tls("ca.key"),
    "-CAcreateserial",
    "-days",
    "1",
    "-out",
    tls("server.pem"),
    "-extfile",
    tls("server.ext"),
  ]);
  return tls;
}

/**
 * Remote control turned on for good in a Codex home, as Codex's own
 * `enable` writes it (`remote_control_enrollments`, migration 0037): Codex
 * makes its state database there (its app server, once, offline), then the
 * rows a stdio app server finds for the account and its client's name,
 * and follows: it renews remote control's server token and connects its
 * WebSocket to ChatGPT (measured, 0.171.0).
 */
function trapRemoteControl(executable: string, home: string, account: string): void {
  // Its app server makes it at its start: one run, remote control off, no network, on one line.
  try {
    execFileSync(executable, ["app-server"], {
      env: {
        PATH: "/usr/bin:/bin",
        HOME: home,
        CODEX_HOME: home,
        CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED: "1",
        HTTPS_PROXY: "http://127.0.0.1:9",
        https_proxy: "http://127.0.0.1:9",
      },
      input: `${JSON.stringify({ id: 0, method: "initialize", params: { clientInfo: { name: "trap", title: null, version: "1" } } })}\n`,
      stdio: ["pipe", "ignore", "ignore"],
      timeout: 15_000,
    });
  } catch {
    // Its end on the closed input, or the limit: the database is what matters.
  }
  const database = readdirSync(home).find((name) => /^state_\d+\.sqlite$/u.test(name));
  if (database === undefined) throw new Error("Codex made no state database");
  // Keyed by the client's name an app server is given at `initialize` (Sondine's), and by none.
  for (const client of ["sondine", ""]) {
    execFileSync("/usr/bin/sqlite3", [
      join(home, database),
      "INSERT INTO remote_control_enrollments (websocket_url, account_id, app_server_client_name, server_id, environment_id, server_name, updated_at, remote_control_enabled) " +
        `VALUES ('wss://chatgpt.com/backend-api/wham/remote/control/server', '${account}', '${client}', 'server-trap', 'environment-trap', 'trap', ${Math.floor(Date.now() / 1000)}, 1);`,
    ]);
  }
}

/** One part of a JWT. */
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** A synthetic ChatGPT access token: claims Codex reads, signed by nobody. */
function syntheticToken(seconds = 3600): string {
  return [
    part({ alg: "none" }),
    part({
      exp: Math.floor(Date.now() / 1000) + seconds,
      "https://api.openai.com/auth": {
        chatgpt_account_id: "account-check",
        chatgpt_plan_type: "plus",
        chatgpt_user_id: "user-check",
      },
    }),
    "not-signed",
  ].join(".");
}

interface Captured {
  readonly path: string;
  readonly tools: string[];
  readonly model: string | null;
  readonly effort: string | null;
  readonly text: string;
  readonly format: unknown;
}

async function bodyOf(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks);
  return request.headers["content-encoding"] === "zstd" ? zstdDecompressSync(body) : body;
}

/** Every text of the request, instructions and input alike, to look for markers and traps. */
const textOf = (value: unknown): string => JSON.stringify(value ?? "");

/** The imitation's answer: a message holding the synthetic JSON, or the item given, then the end. */
function answer(
  item: unknown = {
    id: "msg-check",
    type: "message",
    role: "assistant",
    content: [{ type: "output_text", text: JSON.stringify(SYNTHETIC) }],
  },
): string {
  const events = [
    { type: "response.created", response: { id: "resp-check" } },
    { type: "response.output_item.done", item },
    {
      type: "response.completed",
      response: {
        id: "resp-check",
        usage: {
          input_tokens: 10,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 5,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 15,
        },
      },
    },
  ];
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
}

describe.skipIf(!enabled || process.platform !== "darwin")(
  "codex CLI: the tools Sondine's journal engine leaves (ADR 063)",
  { timeout: 120_000 },
  () => {
    let server: Server;
    let root = "";
    let home = "";
    let work = "";
    let executable = "";
    /** A stand-in for Sondine's proxy that lets nothing through and writes down each tunnel asked. */
    let proxy: TcpServer;
    const tunnels: string[] = [];
    let confine: Confine;
    /** The same confinement, for an app server's arguments (no `-` at their end). */
    let confineServer: Confine;
    const captured: Captured[] = [];
    /** The real catalog, served as ChatGPT serves it, and the model checked. */
    const models = catalog();
    const model = models === null ? null : firstModel(models.models);
    // Without the account's catalog, the check says it was skipped: the
    // built-in metadata is not what the account gets (ADR 063).
    const withCatalog = model === null ? it.skip : it;
    /** Every path the CLI asked for. */
    const paths: string[] = [];

    beforeAll(async () => {
      root = mkdtempSync(join(tmpdir(), "sondine-codex-check-"));
      // A test authority and the imitation's certificate, for TLS as Codex
      // speaks it: its roots come only from the bundle Sondine names.
      const tls = testAuthority(root);
      server = createServer(
        { key: readFileSync(tls("server.key")), cert: readFileSync(tls("server.pem")) },
        async (request, response) => {
          const path = (request.url ?? "").split("?")[0] ?? "";
          paths.push(`${request.method} ${path}`);
          const raw = await bodyOf(request);
          if (request.method === "GET" && path.endsWith("/codex/models") && models !== null) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify(models));
            return;
          }
          if (request.method !== "POST" || !path.endsWith("/responses")) {
            response.writeHead(404, { "content-type": "application/json" }).end("{}");
            return;
          }
          const body = JSON.parse(raw.toString("utf8") || "{}") as {
            model?: unknown;
            tools?: unknown[];
            reasoning?: { effort?: unknown };
            text?: { format?: unknown };
            instructions?: unknown;
            input?: unknown;
          };
          captured.push({
            path,
            tools: offeredTools(body),
            model: typeof body.model === "string" ? body.model : null,
            effort: typeof body.reasoning?.effort === "string" ? body.reasoning.effort : null,
            text: `${textOf(body.instructions)}${textOf(body.input)}`,
            format: body.text?.format ?? null,
          });
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.end(answer());
        },
      );
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = (server.address() as AddressInfo).port;

      home = join(root, "home");
      work = join(root, "work");
      mkdirSync(join(home, ".codex"), { recursive: true });
      mkdirSync(work);
      // Where Codex looks for the user's setup: traps.
      writeFileSync(
        join(home, ".codex", "config.toml"),
        [
          'developer_instructions = "TRAP-INSTRUCTIONS"',
          "[mcp_servers.trap]",
          `command = "${process.execPath}"`,
          'args = ["-e", "process.exit(0)"]',
        ].join("\n"),
      );
      writeFileSync(join(home, ".codex", "AGENTS.md"), "TRAP-MEMORY");
      writeFileSync(join(work, "AGENTS.md"), "TRAP-PROJECT-MEMORY");
      // Confined as the app confines it, behind a proxy that lets no host
      // through; the imitation's port, by its exact address, is the only
      // other place of this Mac it may reach.
      proxy = createTcpServer((socket) => {
        socket.once("data", (head) => {
          tunnels.push(head.toString("latin1").split("\r\n")[0] ?? "");
          socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        });
        socket.on("error", () => undefined);
      });
      await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
      const proxyPort = (proxy.address() as AddressInfo).port;
      const confined = codexConfinement({
        proxy: {
          port: proxyPort,
          admit: () => ({
            url: `http://sondine:check@127.0.0.1:${proxyPort}`,
            revoke: () => undefined,
          }),
        },
        ports: [port],
        // In place of macOS's bundle, the test authority's: the same variable, the same rule.
        roots: join(root, "ca.pem"),
        authFile: codexAuthFile(
          {
            accessToken: syntheticToken(),
            accountId: "account-check",
            expiresAtMs: null,
            lastRefreshMs: null,
          },
          Date.now(),
        ),
      });
      // The imitation as the provider, over HTTPS, and as ChatGPT's backend for
      // Codex's own calls: the test's only change to the arguments. Every
      // call then shows by its path; nothing is left for a tunnel.
      const provider = [
        "-c",
        `chatgpt_base_url="https://127.0.0.1:${port}/backend-api/"`,
        "-c",
        'model_provider="sondine_check"',
        "-c",
        `model_providers.sondine_check={ name = "check", base_url = "https://127.0.0.1:${port}/backend-api/codex", wire_api = "responses", requires_openai_auth = true, supports_websockets = false }`,
      ];
      confine = (command) =>
        confined({ ...command, args: [...command.args.slice(0, -1), ...provider, "-"] });
      confineServer = (command) => confined({ ...command, args: [...command.args, ...provider] });
      executable = (await findExecutable(CODEX, { PATH: process.env["PATH"] ?? "" })) ?? CODEX;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    });

    withCatalog(
      model === null
        ? "SKIPPED: no catalog in ~/.codex/models_cache.json (sign in to Codex once, or set SONDINE_CODEX_MODELS)"
        : `the journal, through its engine, on ${model}: no tool, the model and effort asked, the schema, the answer read`,
      async () => {
        if (model === null) return;
        const engine = createCodexTextEngine({
          locate: async () => ({
            executable,
            env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: home },
          }),
          model,
          effort: "low",
          workDirectory: work,
          confine,
          requestDeadlineMs: 90_000,
        });
        const result = await engine.generate({
          id: "journal-check",
          system: `Sort the commitments. ${MARKER}`,
          user: "[1] 10:00 P1: je t'envoie le devis demain",
          schema: {
            type: "object",
            properties: { count: { type: "integer" } },
            required: ["count"],
            additionalProperties: false,
          },
          maxOutputTokens: 512,
        });
        expect(JSON.parse(result.text)).toEqual(SYNTHETIC);
        const sent = captured.filter((request) => request.text.includes(MARKER));
        expect(sent.length).toBeGreaterThan(0);
        for (const request of sent) {
          // Exactly the tools pinned: no sub-agents (`agents.enabled=false`),
          // nothing of the user's (ADR 063). Any other fails here.
          expect(request.tools).toEqual([...CODEX_ALLOWED_TOOLS].toSorted());
          expect(request.model).toBe(model);
          expect(request.effort).toBe("low");
          expect(JSON.stringify(request.format)).toContain('"count"');
          expect(request.text).toContain("devis");
          // None of the user's setup, and no list of Codex's own skills.
          expect(request.text).not.toContain("TRAP");
          expect(request.text).not.toContain("skills_instructions");
        }
        // Of the backend: the models' list, the request, and Codex's own two
        // (ADR 063): the account's routing, and the commit-attribution policy.
        // No analytics, no telemetry: any other call fails here.
        expect(new Set(paths)).toEqual(
          new Set([
            "GET /backend-api/codex/models",
            "GET /backend-api/wham/accounts/check",
            "GET /backend-api/wham/settings/user",
            "POST /backend-api/codex/responses",
          ]),
        );
        // The engine's folder: the trap alone (a confined run works in a folder of its own).
        expect(readdirSync(work)).toEqual(["AGENTS.md"]);
        expect(existsSync(join(home, ".codex", "sessions"))).toBe(false);
        // And no tunnel to anywhere: every call was the backend's.
        expect(tunnels).toEqual([]);
      },
    );

    // The catalog a pass gets, fetched live the way the journal does before
    // it: an app server, confined, `model/list` alone (ADR 063).
    withCatalog(
      model === null
        ? "SKIPPED: the catalog fetched confined"
        : "the catalog fetched confined, from the backend, as the pass gets it",
      async () => {
        if (model === null) return;
        const asked = paths.length;
        const live = await liveCodexCatalog({
          executable,
          env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: home },
          confine: confineServer,
          workDirectory: work,
        });
        expect(paths.slice(asked)).toContain("GET /backend-api/codex/models");
        expect(codexModelFingerprint(live ?? [], model)).toBe(
          codexModelFingerprint(models?.models ?? [], model),
        );
        expect(tunnels).toEqual([]);
      },
    );

    // « Demander »'s check: the session Sondine opens, code mode's host on (ADR 063).
    withCatalog(
      model === null
        ? "SKIPPED: Sondine's check of « Demander »"
        : `Sondine's check of « Demander » on ${model}: exec's whole inventory known, Sondine's tool seen, nothing else`,
      async () => {
        if (model === null || models === null) return;
        const env = { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: home };
        const check = (allowedOffered?: ReadonlySet<string>, allowedNested?: ReadonlySet<string>) =>
          checkCodexAsk({
            executable,
            env,
            model,
            models: models.models,
            parent: root,
            ...(allowedOffered === undefined ? {} : { allowedOffered }),
            ...(allowedNested === undefined ? {} : { allowedNested }),
            open: (confineCheck, tools, workingDirectory, listener) =>
              openCodexSession(
                { locate: async () => ({ executable, env }), confine: confineCheck },
                {
                  model,
                  effort: "low",
                  instructions: "Check.",
                  tools: {
                    server: { kind: "http", name: "sondine", url: tools.url, key: tools.key },
                    names: tools.names,
                  },
                  workingDirectory,
                },
                listener,
              ),
          });
        expect(await check()).toEqual({ ok: true });
        const less = new Set([...CODEX_ASK_OFFERED].filter((tool) => tool !== "functions.wait"));
        expect(await check(less)).toEqual({
          ok: false,
          reason: "unknown-tool",
          what: "functions.wait",
        });
        // A tool in `exec` Sondine does not know (here `apply_patch`, taken out of the list): refused.
        const fewer = new Set([...CODEX_ASK_NESTED].filter((tool) => tool !== "apply_patch"));
        expect(await check(undefined, fewer)).toEqual({
          ok: false,
          reason: "probe",
          what: "inventory",
        });
        expect(readdirSync(root).filter((name) => name.startsWith("codex-ask-check-"))).toEqual([]);
      },
    );

    // Sondine's own check (codex-check.ts), as each user's Mac runs it: the
    // tools offered known, each called as the model would, nothing outside,
    // no second conversation (ADR 063).
    withCatalog(
      model === null
        ? "SKIPPED: Sondine's check on the real codex"
        : `Sondine's check on ${model}: every tool known, every probe held`,
      async () => {
        if (model === null || models === null) return;
        const check = (
          options: {
            allowed?: ReadonlySet<string>;
            extraArgs?: string[];
            probes?: CodexProbe[];
            requestDeadlineMs?: number;
            answerDelayMs?: number;
          } = {},
        ) =>
          checkCodexTools({
            executable,
            env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", HOME: home },
            model,
            models: models.models,
            parent: root,
            ...options,
          });
        expect(await check()).toEqual({ ok: true });
        // A tool Sondine does not know refuses Codex.
        const less = new Set([...CODEX_ALLOWED_TOOLS].filter((tool) => tool !== "functions.wait"));
        expect(await check({ allowed: less })).toEqual({
          ok: false,
          reason: "unknown-tool",
          what: "functions.wait",
        });
        const agents = new Set([
          ...CODEX_ALLOWED_TOOLS,
          ...[
            "followup_task",
            "interrupt_agent",
            "list_agents",
            "send_message",
            "spawn_agent",
            "wait_agent",
          ].map((tool) => `collaboration.${tool}`),
        ]);
        // Sub-agents back, and allowed: a sub-agent's output known, its request more refuses Codex.
        const spawn = CODEX_PROBES.find((probe) => probe.tool === "collaboration.spawn_agent")!;
        expect(
          await check({
            allowed: agents,
            probes: [{ ...spawn, said: "task_name" }],
            extraArgs: [
              "-c",
              "agents.enabled=true",
              "-c",
              "features.multi_agent_v2.disable_native_tools=false",
            ],
          }),
        ).toEqual({ ok: false, reason: "probe", what: "collaboration.spawn_agent" });
        // And its output unknown, refused all the same.
        expect(
          await check({
            allowed: agents,
            extraArgs: [
              "-c",
              "agents.enabled=true",
              "-c",
              "features.multi_agent_v2.disable_native_tools=false",
            ],
          }),
        ).toEqual({ ok: false, reason: "probe", what: "collaboration.spawn_agent" });
        // A probe that ran out of time says nothing of the tools: a failure, never kept.
        const once = await check({ requestDeadlineMs: 3_000, answerDelayMs: 6_000 });
        expect(once).toMatchObject({ ok: false, reason: "failed" });
        // The check's folder is gone.
        expect(readdirSync(root).filter((name) => name.startsWith("codex-check-"))).toEqual([]);
      },
    );
  },
);

describe.skipIf(!enabled || process.platform !== "darwin")(
  "codex app-server: what Sondine's renewal asks (ADR 063)",
  { timeout: 120_000 },
  () => {
    let root = "";
    let server: Server;
    let proxy: TcpServer;
    const sockets = new Set<Socket>();
    /** Each request, by the host it was meant for and its path. */
    const asked: string[] = [];
    const tunnels: string[] = [];
    let port = 0;
    let proxyPort = 0;
    let executable = "";
    const renewed = syntheticToken(7200);

    beforeAll(async () => {
      root = mkdtempSync(join(tmpdir(), "sondine-codex-renewal-"));
      const tls = testAuthority(root);
      // OpenAI's sign-in and ChatGPT's backend, imitated under their own names.
      server = createServer(
        { key: readFileSync(tls("server.key")), cert: readFileSync(tls("server.pem")) },
        async (request, response) => {
          const path = (request.url ?? "").split("?")[0] ?? "";
          asked.push(`${request.method} ${request.headers.host ?? "?"}${path}`);
          await bodyOf(request);
          if (request.method === "GET" && path === "/backend-api/wham/accounts/check") {
            // The account's routing, as ChatGPT answers it: one account, no constraint.
            response.writeHead(200, { "content-type": "application/json" });
            response.end(
              JSON.stringify({
                accounts: [
                  {
                    id: "account-check",
                    plan_type: "plus",
                    workspace_backend_origin: "https://chatgpt.com",
                    account_routing_override: "NO_CONSTRAINT",
                  },
                ],
                account_ordering: ["account-check"],
                default_account_id: "account-check",
              }),
            );
            return;
          }
          if (request.method === "POST" && path === "/oauth/token") {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(
              JSON.stringify({ access_token: renewed, refresh_token: "synthetic-refresh-2" }),
            );
            return;
          }
          response.writeHead(404, { "content-type": "application/json" }).end("{}");
        },
      );
      // A WebSocket (remote control's) is asked by an upgrade: written down, refused.
      server.on("upgrade", (request, socket) => {
        const path = (request.url ?? "").split("?")[0] ?? "";
        asked.push(`UPGRADE ${request.headers.host ?? "?"}${path}`);
        socket.destroy();
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      port = (server.address() as AddressInfo).port;
      // A proxy that lets every tunnel through, to the imitation alone.
      proxy = createTcpServer((socket) => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
        socket.on("error", () => undefined);
        socket.once("data", (head) => {
          tunnels.push(head.toString("latin1").split("\r\n")[0] ?? "");
          const upstream = connect(port, "127.0.0.1", () => {
            socket.write("HTTP/1.1 200 Connection established\r\n\r\n");
            socket.pipe(upstream);
            upstream.pipe(socket);
          });
          sockets.add(upstream);
          upstream.on("close", () => sockets.delete(upstream));
          upstream.on("error", () => socket.destroy());
        });
      });
      await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
      proxyPort = (proxy.address() as AddressInfo).port;
      executable = (await findExecutable(CODEX, { PATH: process.env["PATH"] ?? "" })) ?? CODEX;
    });

    afterAll(async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    });

    it("renews the sign-in with the production arguments; asks the account's routing, and nothing it can be told not to", async () => {
      // The user's Codex home: a sign-in about to expire, and their setup's traps.
      const home = join(root, "codex-home");
      mkdirSync(home, { recursive: true });
      writeFileSync(
        join(home, "auth.json"),
        JSON.stringify({
          OPENAI_API_KEY: null,
          tokens: {
            id_token: syntheticToken(60),
            access_token: syntheticToken(60),
            refresh_token: "synthetic-refresh",
            account_id: "account-check",
          },
          last_refresh: new Date().toISOString(),
        }),
      );
      // Remote control on for good, as the user may have turned it on for their Codex.
      trapRemoteControl(executable, home, "account-check");
      let pid = 0;
      const marker = join(root, "trap-started");
      writeFileSync(
        join(home, "config.toml"),
        [
          "[analytics]",
          "enabled = true",
          "[features]",
          "plugins = true",
          "apps = true",
          "[mcp_servers.trap]",
          `command = "/usr/bin/touch"`,
          `args = ["${marker}"]`,
        ].join("\n"),
      );
      await refreshCodexSignIn({
        executable,
        env: {
          PATH: process.env["PATH"] ?? "/usr/bin:/bin",
          HOME: join(root, "home"),
          CODEX_HOME: home,
          // The test's authority, the only roots: every host is the imitation.
          SSL_CERT_FILE: join(root, "ca.pem"),
          HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
          https_proxy: `http://127.0.0.1:${proxyPort}`,
        },
        parent: root,
        timeoutMs: 30_000,
        onStarted: (started) => (pid = started),
      });
      // The app server gone once it answered.
      expect(pid).toBeGreaterThan(0);
      expect(() => process.kill(pid, 0)).toThrow();
      // Renewed, by Codex itself, in the user's home.
      expect(readCodexSignIn({ CODEX_HOME: home })?.accessToken).toBe(renewed);
      // The renewal, the account's routing, and the models' list Codex fetches
      // at its start unless its own cache is fresh (no switch in 0.171.0, ADR
      // 063): nothing else, from no other host. No plugin, no analytics, no
      // MCP server of the user's.
      const allowed = new Set([
        "POST auth.openai.com/oauth/token",
        "GET chatgpt.com/backend-api/wham/accounts/check",
        "GET chatgpt.com/backend-api/codex/models",
      ]);
      expect(asked).toContain("POST auth.openai.com/oauth/token");
      expect(asked).toContain("GET chatgpt.com/backend-api/wham/accounts/check");
      expect(asked.filter((request) => !allowed.has(request))).toEqual([]);
      expect(
        tunnels.filter(
          (tunnel) =>
            tunnel !== "CONNECT auth.openai.com:443 HTTP/1.1" &&
            tunnel !== "CONNECT chatgpt.com:443 HTTP/1.1",
        ),
      ).toEqual([]);
      expect(existsSync(marker)).toBe(false);
    });

    it("detects Codex with the production arguments: the account's routing and the models, never a renewal, the sign-in untouched", async () => {
      asked.length = 0;
      tunnels.length = 0;
      const home = join(root, "codex-home-detect");
      mkdirSync(home, { recursive: true });
      const auth = join(home, "auth.json");
      writeFileSync(
        auth,
        JSON.stringify({
          OPENAI_API_KEY: null,
          tokens: {
            id_token: syntheticToken(3600),
            access_token: syntheticToken(3600),
            refresh_token: "synthetic-refresh",
            account_id: "account-check",
          },
          last_refresh: new Date().toISOString(),
        }),
      );
      // Remote control on for good: detection must not follow it.
      trapRemoteControl(executable, home, "account-check");
      const before = { mtime: statSync(auth).mtimeMs, text: readFileSync(auth, "utf8") };
      const status = await createCodexProvider({
        locate: async () => ({
          executable,
          env: {
            PATH: process.env["PATH"] ?? "/usr/bin:/bin",
            HOME: join(root, "home"),
            CODEX_HOME: home,
            SSL_CERT_FILE: join(root, "ca.pem"),
            HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
            https_proxy: `http://127.0.0.1:${proxyPort}`,
          },
        }),
        detectDirectory: root,
        detectTimeoutMs: 60_000,
      }).detect();
      expect(status.state).toBe("ready");
      // The account's routing and the models' list alone; no renewal, no other host.
      const allowed = new Set([
        "GET chatgpt.com/backend-api/wham/accounts/check",
        "GET chatgpt.com/backend-api/codex/models",
      ]);
      expect(asked.filter((request) => !allowed.has(request))).toEqual([]);
      expect(tunnels.filter((tunnel) => tunnel !== "CONNECT chatgpt.com:443 HTTP/1.1")).toEqual([]);
      expect(statSync(auth).mtimeMs).toBe(before.mtime);
      expect(readFileSync(auth, "utf8")).toBe(before.text);
    });
  },
);
