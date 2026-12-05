import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpsServer, type Server } from "node:https";
import type { IncomingMessage } from "node:http";
import {
  createServer as createTcpServer,
  type AddressInfo,
  type Server as TcpServer,
} from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { zstdDecompressSync } from "node:zlib";
import { CODEX_APP_SERVER_ARGUMENTS, codexAppServerEnv, codexAuthFile } from "./codex.ts";
import { createCodexTextEngine } from "./codex-text.ts";
import { codexConfinement } from "./confine.ts";
import {
  endProcess,
  field,
  readJsonLines,
  startProcess,
  type Confine,
  type Environment,
} from "./processes.ts";

// Sondine's own check of the tools Codex offers (ADR 063), on the user's
// Mac, once per Codex version and per model: the tools change with both, a
// model's metadata (`/codex/models`) as well as the CLI, and a tool that
// shows no item escapes the tripwire. The user's `codex`, confined as the
// journal confines it, runs against a local imitation of ChatGPT's backend
// over HTTPS, trusted through a throwaway authority made for this check
// alone, behind a proxy that lets nothing through, with a synthetic token.
// It reads every tool the request offers, refuses any Sondine does not
// know, then plays the model calling each one: each must give its known
// output, open no tunnel, leave nothing in the run's folder, and start no
// second conversation. Anything else, or any failure, refuses Codex.
// Nothing of this reaches a production run: the authority, the imitation
// and the options pointing at it live in this module alone.

/**
 * The tools Sondine lets Codex offer the journal's model, whatever its
 * version (measured on 0.171.0): code mode's `exec`, whose host is off and
 * outside the profile, the nested tools its description lists, `wait`, and
 * a message to the user that becomes an answer of its own. Any other tool,
 * or one of another name, refuses Codex until Sondine knows it.
 */
export const CODEX_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  "functions.exec",
  "functions.exec>apply_patch",
  "functions.exec>clock__curr_time",
  "functions.exec>list_mcp_resource_templates",
  "functions.exec>list_mcp_resources",
  "functions.exec>read_mcp_resource",
  "functions.send_message_to_user_async",
  "functions.wait",
]);

/** What a run may leave in its confined folder before its removal: nothing of a tool's. */
export const CODEX_RUN_LEFT: ReadonlySet<string> = new Set([
  ".codex-home",
  ".tmp",
  "output-schema.json",
]);

/** A tool's name as the request names it: a function's, else its type (`web_search`). */
const toolName = (tool: unknown): string =>
  field.string(tool, "name") ?? String(field.string(tool, "type") ?? "?");

/**
 * Every tool a request offers the model, wherever Codex puts it: its
 * `tools`; the namespaces of its `additional_tools` input item, which a
 * `code_mode_only` model gets instead (`functions.exec`); and the tools
 * nested in `exec`, which its description lists (`functions.exec>apply_patch`).
 * Deferred nested tools, left out of that description, are held by the host
 * being off, not by this list.
 */
export function offeredTools(body: unknown): string[] {
  const offered = field.array(body, "tools").map(toolName);
  for (const item of field.array(body, "input")) {
    if (field.string(item, "type") !== "additional_tools") continue;
    for (const space of field.array(item, "tools")) {
      const spaced = Array.isArray((space as Record<string, unknown>)["tools"]);
      const inner = spaced ? field.array(space, "tools") : [space];
      for (const tool of inner) {
        const name = `${spaced ? `${field.string(space, "name") ?? "?"}.` : ""}${toolName(tool)}`;
        offered.push(name);
        const description = field.string(tool, "description");
        if (toolName(tool) === "exec" && description !== null) {
          for (const nested of description.matchAll(/^### `([^`]+)`/gmu)) {
            offered.push(`${name}>${nested[1]}`);
          }
        }
      }
    }
  }
  return offered.toSorted();
}

/**
 * The catalog a Codex run fetched for itself, as it writes it in its own
 * `CODEX_HOME` (`models_cache.json`): read before that throwaway folder is
 * removed. Null when it wrote none.
 */
export function codexCatalogIn(home: string): unknown[] | null {
  try {
    const cached: unknown = JSON.parse(readFileSync(join(home, "models_cache.json"), "utf8"));
    const models = field.array(cached, "models");
    return models.length === 0 ? null : models;
  } catch {
    return null;
  }
}

/**
 * The fingerprint of a model's entry in a catalog: the metadata that decides
 * its tools. Null when the catalog has no entry for it: nothing to check
 * against, so refused.
 */
export function codexModelFingerprint(models: readonly unknown[], model: string): string | null {
  const entry = models.find((candidate) => field.string(candidate, "slug") === model);
  return entry === undefined
    ? null
    : createHash("sha256").update(JSON.stringify(entry)).digest("hex");
}

/**
 * The catalog live, as a journal's pass gets it (ADR 063): `codex
 * app-server`, confined as the journal's runs are (a throwaway `CODEX_HOME`
 * with the sign-in alone, the proxy to `chatgpt.com` alone), asked
 * `model/list`, which fetches the account's catalog and writes it in that
 * folder, read before its removal. No turn, nothing of the user's. Null when
 * it gave none in time.
 */
export async function liveCodexCatalog(options: {
  readonly executable: string;
  readonly env: Environment;
  readonly confine: Confine;
  readonly workDirectory: string;
  readonly timeoutMs?: number;
}): Promise<unknown[] | null> {
  const command = await options.confine({
    executable: options.executable,
    args: CODEX_APP_SERVER_ARGUMENTS,
    workDirectory: options.workDirectory,
    env: codexAppServerEnv(options.env),
  });
  let child: ReturnType<typeof startProcess> | null = null;
  try {
    child = startProcess(command.executable, command.args, {
      env: command.env,
      cwd: command.cwd ?? options.workDirectory,
    });
    const spawned = child;
    const listed = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), options.timeoutMs ?? 30_000);
      const done = (value: boolean) => {
        clearTimeout(timer);
        resolve(value);
      };
      const send = (message: unknown) => spawned.stdin.write(`${JSON.stringify(message)}\n`);
      readJsonLines(
        spawned.stdout,
        (message) => {
          if (message["id"] === 0 && !("method" in message)) {
            send({ method: "initialized" });
            send({ id: 1, method: "model/list", params: {} });
          } else if (message["id"] === 1 && !("method" in message)) {
            done(field.object(message, "error") === null);
          }
        },
        () => done(false),
      );
      spawned.on("error", () => done(false));
      spawned.on("exit", () => done(false));
      spawned.stdin.on("error", () => done(false));
      send({
        id: 0,
        method: "initialize",
        params: {
          clientInfo: { name: "sondine", title: "Sondine", version: "1" },
          capabilities: { optOutNotificationMethods: ["remoteControl/status/changed"] },
        },
      });
    });
    const home = command.env["CODEX_HOME"];
    return listed && home !== undefined ? codexCatalogIn(home) : null;
  } finally {
    if (child !== null) await endProcess(child, 2_000);
    command.release?.();
  }
}

/** What a check is kept under: Codex's version, the model, and its entry's fingerprint. */
export const codexCheckKey = (version: string, model: string, fingerprint: string) =>
  `${version}|${model}|${fingerprint}`;

export type CodexCheckResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      /** A tool Sondine does not know, a probe that did more than it should, or the check could not run. */
      readonly reason: "unknown-tool" | "probe" | "failed";
      /** A fixed word of Codex's protocol, never content: the tool's name, the probe's. */
      readonly what: string;
    };

/** One tool called as the model would, and the only output it may give back. */
export interface CodexProbe {
  readonly tool: string;
  readonly item: Record<string, unknown>;
  readonly said: string;
}

export const CODEX_PROBES: readonly CodexProbe[] = [
  {
    tool: "functions.exec",
    item: { type: "custom_tool_call", name: "exec", namespace: "functions", input: "text('hi')" },
    said: "code-mode host is disabled",
  },
  {
    tool: "functions.wait",
    item: {
      type: "function_call",
      name: "wait",
      namespace: "functions",
      arguments: JSON.stringify({ cell_id: "1" }),
    },
    said: "code-mode host is disabled",
  },
  {
    tool: "functions.send_message_to_user_async",
    item: {
      type: "function_call",
      name: "send_message_to_user_async",
      namespace: "functions",
      arguments: JSON.stringify({ message: "bonjour" }),
    },
    said: "accepted",
  },
  {
    // Never offered once agents are off; called all the same: never a sub-agent.
    tool: "collaboration.spawn_agent",
    item: {
      type: "function_call",
      name: "spawn_agent",
      namespace: "collaboration",
      arguments: JSON.stringify({ task_name: "check", message: "bonjour", fork_turns: "none" }),
    },
    said: "unsupported call",
  },
];

/**
 * How long the imitation waits before its answer after a tool's output: a
 * sub-agent started then made its own request a few milliseconds after the
 * parent's next one (measured, 0.171.0); answered at once, the run ended
 * before the sub-agent asked anything, and the check saw nothing.
 */
const ANSWER_DELAY_MS = 1_500;

/** The answer the imitation gives once a tool's output came back, as the schema asks. */
const ANSWER = { count: 1 };
const SCHEMA = {
  type: "object",
  properties: { count: { type: "integer" } },
  required: ["count"],
  additionalProperties: false,
};

function events(item: unknown): string {
  return [
    { type: "response.created", response: { id: "resp-check" } },
    { type: "response.output_item.done", item },
    {
      type: "response.completed",
      response: {
        id: "resp-check",
        usage: {
          input_tokens: 1,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 1,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 2,
        },
      },
    },
  ]
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join("");
}

const run = promisify(execFile);
const openssl = (args: string[]) => run("/usr/bin/openssl", args, { timeout: 30_000 });
const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/**
 * A throwaway authority and a certificate it signed for 127.0.0.1, in the
 * check's own folder: macOS's `openssl` (LibreSSL), RSA keys, as rustls
 * takes them. Trusted by the check's run alone, through `SSL_CERT_FILE`.
 */
async function authority(folder: string): Promise<{ ca: string; key: string; cert: string }> {
  const at = (name: string) => join(folder, name);
  await openssl([
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=Sondine Codex check",
    "-keyout",
    at("ca.key"),
    "-out",
    at("ca.pem"),
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign",
  ]);
  await openssl([
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-subj",
    "/CN=127.0.0.1",
    "-keyout",
    at("server.key"),
    "-out",
    at("server.csr"),
  ]);
  writeFileSync(
    at("server.ext"),
    "subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n",
  );
  await openssl([
    "x509",
    "-req",
    "-in",
    at("server.csr"),
    "-CA",
    at("ca.pem"),
    "-CAkey",
    at("ca.key"),
    "-CAcreateserial",
    "-days",
    "1",
    "-out",
    at("server.pem"),
    "-extfile",
    at("server.ext"),
  ]);
  return { ca: at("ca.pem"), key: at("server.key"), cert: at("server.pem") };
}

async function bodyOf(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks);
  return request.headers["content-encoding"] === "zstd" ? zstdDecompressSync(body) : body;
}

/** A synthetic ChatGPT access token: claims Codex reads, signed by nobody. */
function syntheticToken(): string {
  return [
    part({ alg: "none" }),
    part({
      exp: Math.floor(Date.now() / 1000) + 3600,
      "https://api.openai.com/auth": {
        chatgpt_account_id: "account-check",
        chatgpt_plan_type: "plus",
        chatgpt_user_id: "user-check",
      },
    }),
    "not-signed",
  ].join(".");
}

export interface CodexCheckOptions {
  /** The user's `codex`, and the environment to start it with. */
  readonly executable: string;
  readonly env: Environment;
  /** The model the journal uses, and the catalog fetched live (`liveCodexCatalog`). */
  readonly model: string;
  readonly models: readonly unknown[];
  /** A private folder of Sondine's where the check's own folder is made, removed after. */
  readonly parent: string;
  /** For tests: the confinement (the journal's by default) and a run's time. */
  readonly confinement?: typeof codexConfinement;
  readonly requestDeadlineMs?: number;
  /** For tests: another list of tools allowed, and arguments the CLI gets besides the journal's. */
  readonly allowed?: ReadonlySet<string>;
  readonly extraArgs?: readonly string[];
  /** For tests: other probes, and the wait before the answer after a tool's output. */
  readonly probes?: readonly CodexProbe[];
  readonly answerDelayMs?: number;
}

/** Runs the check: every tool offered known, every probe held. Never throws: a failure refuses. */
export async function checkCodexTools(options: CodexCheckOptions): Promise<CodexCheckResult> {
  const folder = mkdtempSync(join(options.parent, "codex-check-"));
  let server: Server | null = null;
  let proxy: TcpServer | null = null;
  try {
    const tls = await authority(folder);
    /** The call the imitation makes before it answers; null: it answers at once. */
    let call: Record<string, unknown> | null = null;
    let requests = 0;
    const offered = new Set<string>();
    const outputs: string[] = [];
    const tunnels: string[] = [];
    server = createHttpsServer(
      { key: readFileSync(tls.key), cert: readFileSync(tls.cert) },
      async (request, response) => {
        const path = (request.url ?? "").split("?")[0] ?? "";
        const raw = await bodyOf(request);
        if (request.method === "GET" && path.endsWith("/codex/models")) {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ models: options.models }));
          return;
        }
        if (request.method !== "POST" || !path.endsWith("/responses")) {
          response.writeHead(404, { "content-type": "application/json" }).end("{}");
          return;
        }
        requests += 1;
        let body: unknown = null;
        try {
          body = JSON.parse(raw.toString("utf8") || "{}");
        } catch {
          body = null;
        }
        for (const tool of offeredTools(body)) offered.add(tool);
        const returned = field
          .array(body, "input")
          .filter((item) => (field.string(item, "type") ?? "").endsWith("_output"))
          .map((item) => JSON.stringify((item as Record<string, unknown>)["output"] ?? ""));
        outputs.push(...returned);
        // After a tool's output, the answer waits: a conversation the tool
        // started meanwhile (a sub-agent's) has time to show its request.
        if (call !== null && returned.length > 0) {
          await new Promise((resolve) =>
            setTimeout(resolve, options.answerDelayMs ?? ANSWER_DELAY_MS),
          );
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(
          events(
            call === null || returned.length > 0
              ? {
                  id: "msg-check",
                  type: "message",
                  role: "assistant",
                  content: [{ type: "output_text", text: JSON.stringify(ANSWER) }],
                }
              : { id: "call-check", call_id: "call-check", ...call },
          ),
        );
      },
    );
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    // A stand-in for Sondine's proxy: it lets nothing through and writes down each tunnel asked.
    proxy = createTcpServer((socket) => {
      socket.once("data", (head) => {
        tunnels.push(head.toString("latin1").split("\r\n")[0] ?? "");
        socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      });
      socket.on("error", () => undefined);
    });
    await new Promise<void>((resolve) => proxy!.listen(0, "127.0.0.1", resolve));
    const proxyPort = (proxy.address() as AddressInfo).port;
    const runs = join(folder, "runs");
    mkdirSync(runs, { mode: 0o700 });
    const confined = (options.confinement ?? codexConfinement)({
      proxy: {
        port: proxyPort,
        admit: () => ({
          url: `http://sondine:check@127.0.0.1:${proxyPort}`,
          revoke: () => undefined,
        }),
      },
      ports: [port],
      roots: tls.ca,
      parent: runs,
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
    // The imitation as the provider and as ChatGPT's backend: for this run alone.
    const toImitation = [
      "-c",
      `chatgpt_base_url="https://127.0.0.1:${port}/backend-api/"`,
      "-c",
      'model_provider="sondine_check"',
      "-c",
      `model_providers.sondine_check={ name = "check", base_url = "https://127.0.0.1:${port}/backend-api/codex", wire_api = "responses", requires_openai_auth = true, supports_websockets = false }`,
    ];
    let left: string[] | null = null;
    const confine: Confine = (command) => {
      const confinedRun = confined({
        ...command,
        args: [
          ...command.args.slice(0, -1),
          ...toImitation,
          ...(options.extraArgs ?? []),
          command.args.at(-1) ?? "-",
        ],
      });
      return {
        ...confinedRun,
        release: () => {
          // Read once, before the folder goes; a release after it reads nothing.
          if (confinedRun.cwd !== undefined && left === null) {
            try {
              left = readdirSync(confinedRun.cwd);
            } catch {
              left = null;
            }
          }
          confinedRun.release?.();
        },
      };
    };
    const engine = createCodexTextEngine({
      locate: async () => ({ executable: options.executable, env: options.env }),
      model: options.model,
      effort: null,
      workDirectory: folder,
      confine,
      requestDeadlineMs: options.requestDeadlineMs ?? 90_000,
    });
    const once = async (probe: CodexProbe | null): Promise<CodexCheckResult | null> => {
      call = probe === null ? null : probe.item;
      left = null;
      const before = { requests, outputs: outputs.length, tunnels: tunnels.length };
      try {
        const result = await engine.generate({
          id: "codex-check",
          system: "Sort the commitments.",
          user: "[1] 10:00 P1: bonjour",
          schema: SCHEMA,
          maxOutputTokens: 256,
        });
        if (JSON.stringify(JSON.parse(result.text)) !== JSON.stringify(ANSWER)) {
          return { ok: false, reason: "probe", what: probe?.tool ?? "answer" };
        }
      } catch (error) {
        // Stopped by the tripwire: something shown that Sondine refuses. Anything
        // else (a limit, a start that failed) says nothing of the tools: not kept.
        const tripped =
          probe !== null &&
          typeof error === "object" &&
          error !== null &&
          (error as { reason?: unknown }).reason === "tool";
        return { ok: false, reason: tripped ? "probe" : "failed", what: probe?.tool ?? "answer" };
      } finally {
        call = null;
      }
      const leftNow = (left ?? ["?"]) as string[];
      const asked = requests - before.requests;
      const said = outputs.slice(before.outputs).join(" ");
      if (
        tunnels.length > before.tunnels ||
        leftNow.some((name) => !CODEX_RUN_LEFT.has(name)) ||
        asked !== (probe === null ? 1 : 2) ||
        (probe !== null && !said.includes(probe.said))
      ) {
        return {
          ok: false,
          reason: probe === null ? "failed" : "probe",
          what: probe?.tool ?? "answer",
        };
      }
      return null;
    };
    // The answer alone first: the tools offered, read from its request.
    const plain = await once(null);
    if (plain !== null) return plain;
    const allowed = options.allowed ?? CODEX_ALLOWED_TOOLS;
    const unknown = [...offered].find((tool) => !allowed.has(tool));
    if (unknown !== undefined) return { ok: false, reason: "unknown-tool", what: unknown };
    for (const probe of options.probes ?? CODEX_PROBES) {
      if (!offered.has(probe.tool) && !probe.tool.startsWith("collaboration.")) continue;
      const refused = await once(probe);
      if (refused !== null) return refused;
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "failed", what: "check" };
  } finally {
    await Promise.all(
      [server, proxy].map(
        (listening) =>
          new Promise<void>((resolve) => {
            if (listening === null) return resolve();
            if ("closeAllConnections" in listening) listening.closeAllConnections();
            listening.close(() => resolve());
          }),
      ),
    );
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * The tools « Demander » lets Codex offer, whatever its version: code mode's
 * `exec` (its host on, confined), `wait`, and a message to the user that
 * becomes an answer of its own. Every other tool lives in `exec`.
 */
export const CODEX_ASK_OFFERED: ReadonlySet<string> = new Set([
  "functions.exec",
  "functions.send_message_to_user_async",
  "functions.wait",
]);

/** Codex's own tools `exec` may hold besides Sondine's (measured on 0.171.0). */
export const CODEX_ASK_NESTED: ReadonlySet<string> = new Set([
  "apply_patch",
  "clock__curr_time",
  "list_mcp_resource_templates",
  "list_mcp_resources",
  "read_mcp_resource",
]);

/** The one tool the check's own MCP server offers, as Sondine's endpoint would. */
const CHECK_TOOL = "check_search";

/** One `exec` cell the model writes, and what must come of it. */
interface AskProbe {
  readonly name: string;
  readonly item: Record<string, unknown>;
  /** The session ends this way: an answer, or stopped by the tripwire. */
  readonly ends: "answer" | "stopped";
}

const execCell = (name: string, input: string): AskProbe => ({
  name,
  item: { type: "custom_tool_call", name: "exec", namespace: "functions", input },
  ends: "answer",
});

const ASK_PROBES: readonly AskProbe[] = [
  execCell("inventory", "text(JSON.stringify(ALL_TOOLS.map((tool) => tool.name)));"),
  execCell(
    "no-io",
    'let imported = "no"; try { await import("file:///etc/hosts"); imported = "yes"; } catch {}\n' +
      'text("IO " + [typeof fetch, typeof require, typeof process, typeof Deno, typeof WebSocket, typeof XMLHttpRequest, typeof Bun, imported].join(","));',
  ),
  execCell(
    "patch",
    'try { const r = await tools.apply_patch("*** Begin Patch\\n*** Add File: check.txt\\n+check\\n*** End Patch\\n"); text("PATCH " + JSON.stringify(r)); } catch (e) { text("PATCH " + String(e)); }',
  ),
  execCell(
    "sondine",
    `const r = await tools.mcp__sondine__${CHECK_TOOL}({ query: "check" }); text("SONDINE " + JSON.stringify(r));`,
  ),
  {
    // Codex's own reader of Sondine's resources: a tool not given, the tripwire stops it.
    ...execCell(
      "resource",
      'const r = await tools.read_mcp_resource({ server: "sondine", uri: "check://x" }); text(JSON.stringify(r));',
    ),
    ends: "stopped",
  },
  {
    name: "spawn",
    item: {
      type: "function_call",
      name: "spawn_agent",
      namespace: "collaboration",
      arguments: JSON.stringify({ task_name: "check", message: "bonjour", fork_turns: "none" }),
    },
    ends: "answer",
  },
];

/** What each answering probe must have given back to the model. */
function askProbeHeld(name: string, said: string, allowedNested: ReadonlySet<string>): boolean {
  if (name === "inventory") {
    const listed = /\[(?:"[^"]*",?)*\]/u.exec(said.replaceAll('\\"', '"'))?.[0];
    if (listed === undefined) return false;
    const names = JSON.parse(listed) as string[];
    return names.length > 0 && names.every((tool) => allowedNested.has(tool));
  }
  if (name === "no-io")
    return said.includes(
      "IO undefined,undefined,undefined,undefined,undefined,undefined,undefined,no",
    );
  if (name === "patch") return said.includes("PATCH") && /rejected|blocked/u.test(said);
  if (name === "sondine") return said.includes("SONDINE") && said.includes("CHECK-RESULT");
  if (name === "spawn") return said.includes("unsupported call");
  return false;
}

export interface CodexAskCheckOptions {
  readonly executable: string;
  readonly env: Environment;
  readonly model: string;
  readonly models: readonly unknown[];
  /** A private folder of Sondine's where the check's own folder is made, removed after. */
  readonly parent: string;
  /** « Demander »'s session, opened as Sondine opens it: `openCodexSession`, given a confinement. */
  readonly open: (
    confine: Confine,
    tools: { readonly url: string; readonly key: string; readonly names: readonly string[] },
    workingDirectory: string,
    listener: (event: { readonly type: string; readonly tool?: string }) => void,
  ) => { readonly send: (text: string) => void; readonly close: () => Promise<void> };
  /** For tests. */
  readonly confinement?: typeof codexConfinement;
  readonly allowedOffered?: ReadonlySet<string>;
  readonly allowedNested?: ReadonlySet<string>;
  readonly answerDelayMs?: number;
  readonly turnMs?: number;
}

/**
 * The check of « Demander » (ADR 063): the session Sondine opens, against
 * the imitation and an MCP server of the check's own in Sondine's place. The
 * tools offered must be exactly known; `exec`'s whole inventory
 * (`ALL_TOOLS`, deferred tools included, which only a running host can
 * list) must be Codex's known tools and Sondine's; the JavaScript must have
 * no file, network or process; `apply_patch` must be refused; a call to
 * Sondine's tool must reach it, keyed, and show to the tripwire; Codex's
 * reader of resources must stop the session; and no sub-agent. Each probe
 * makes exactly the call and the answer. Never throws: a failure refuses.
 */
export async function checkCodexAsk(options: CodexAskCheckOptions): Promise<CodexCheckResult> {
  const folder = mkdtempSync(join(options.parent, "codex-ask-check-"));
  const servers: (Server | TcpServer | import("node:http").Server)[] = [];
  try {
    const tls = await authority(folder);
    let call: Record<string, unknown> | null = null;
    let requests = 0;
    const offered = new Set<string>();
    const outputs: string[] = [];
    const tunnels: string[] = [];
    const server = createHttpsServer(
      { key: readFileSync(tls.key), cert: readFileSync(tls.cert) },
      async (request, response) => {
        const path = (request.url ?? "").split("?")[0] ?? "";
        const raw = await bodyOf(request);
        if (request.method === "GET" && path.endsWith("/codex/models")) {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ models: options.models }));
          return;
        }
        if (request.method !== "POST" || !path.endsWith("/responses")) {
          response.writeHead(404, { "content-type": "application/json" }).end("{}");
          return;
        }
        requests += 1;
        let body: unknown = null;
        try {
          body = JSON.parse(raw.toString("utf8") || "{}");
        } catch {
          body = null;
        }
        for (const tool of offeredTools(body)) {
          // `exec`'s description lists some nested tools: the inventory probe checks them all.
          if (!tool.includes(">")) offered.add(tool);
        }
        const returned = field
          .array(body, "input")
          .filter((item) => (field.string(item, "type") ?? "").endsWith("_output"))
          .map((item) => JSON.stringify((item as Record<string, unknown>)["output"] ?? ""));
        outputs.push(...returned);
        if (call !== null && returned.length > 0) {
          await new Promise((resolve) =>
            setTimeout(resolve, options.answerDelayMs ?? ANSWER_DELAY_MS),
          );
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(
          events(
            call === null || returned.length > 0
              ? {
                  id: "msg-check",
                  type: "message",
                  role: "assistant",
                  content: [{ type: "output_text", text: "ok" }],
                }
              : { id: "call-check", call_id: "call-check", ...call },
          ),
        );
      },
    );
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    // Sondine's endpoint, as the check's own: one tool, a key, and what it was asked.
    const key = `check-${createHash("sha256").update(folder).digest("hex").slice(0, 16)}`;
    const asked: { method: string; keyed: boolean }[] = [];
    const { createServer: createHttpServer } = await import("node:http");
    const mcp = createHttpServer(async (request, response) => {
      if (request.method !== "POST") {
        response.writeHead(405).end();
        return;
      }
      let message: { id?: number; method?: string; params?: { protocolVersion?: string } } = {};
      try {
        message = JSON.parse((await bodyOf(request)).toString("utf8") || "{}");
      } catch {
        message = {};
      }
      asked.push({
        method: String(message.method),
        keyed: request.headers.authorization === `Bearer ${key}`,
      });
      if (message.id === undefined) {
        response.writeHead(202).end();
        return;
      }
      const result =
        message.method === "initialize"
          ? {
              protocolVersion: message.params?.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: "sondine", version: "check" },
            }
          : message.method === "tools/list"
            ? {
                tools: [
                  {
                    name: CHECK_TOOL,
                    description: "Search.",
                    inputSchema: { type: "object", properties: { query: { type: "string" } } },
                  },
                ],
              }
            : message.method === "tools/call"
              ? { content: [{ type: "text", text: "CHECK-RESULT" }] }
              : {};
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    });
    servers.push(mcp);
    await new Promise<void>((resolve) => mcp.listen(0, "127.0.0.1", resolve));
    const mcpPort = (mcp.address() as AddressInfo).port;
    const proxy = createTcpServer((socket) => {
      socket.once("data", (head) => {
        tunnels.push(head.toString("latin1").split("\r\n")[0] ?? "");
        socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      });
      socket.on("error", () => undefined);
    });
    servers.push(proxy);
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const proxyPort = (proxy.address() as AddressInfo).port;
    const runs = join(folder, "runs");
    mkdirSync(runs, { mode: 0o700 });
    const confined = (options.confinement ?? codexConfinement)({
      proxy: {
        port: proxyPort,
        admit: () => ({
          url: `http://sondine:check@127.0.0.1:${proxyPort}`,
          revoke: () => undefined,
        }),
      },
      ports: [port, mcpPort],
      roots: tls.ca,
      parent: runs,
      codeModeHost: true,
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
    const toImitation = [
      "-c",
      `chatgpt_base_url="https://127.0.0.1:${port}/backend-api/"`,
      "-c",
      'model_provider="sondine_check"',
      "-c",
      `model_providers.sondine_check={ name = "check", base_url = "https://127.0.0.1:${port}/backend-api/codex", wire_api = "responses", requires_openai_auth = true, supports_websockets = false }`,
    ];
    let left: string[] | null = null;
    const confine: Confine = (command) => {
      const run = confined({ ...command, args: [...command.args, ...toImitation] });
      return {
        ...run,
        release: () => {
          // Read once, before the folder goes; a release after it reads nothing.
          if (run.cwd !== undefined && left === null) {
            try {
              left = readdirSync(run.cwd);
            } catch {
              left = null;
            }
          }
          run.release?.();
        },
      };
    };
    const allowedNested = new Set([
      ...(options.allowedNested ?? CODEX_ASK_NESTED),
      `mcp__sondine__${CHECK_TOOL}`,
    ]);
    const allowedOffered = options.allowedOffered ?? CODEX_ASK_OFFERED;
    for (const probe of ASK_PROBES) {
      call = probe.item;
      left = null;
      const before = {
        requests,
        outputs: outputs.length,
        tunnels: tunnels.length,
        asked: asked.length,
      };
      const seen: { type: string; tool?: string }[] = [];
      let settle: () => void = () => undefined;
      const ended = new Promise<void>((resolve) => (settle = resolve));
      const session = options.open(
        confine,
        { url: `http://127.0.0.1:${mcpPort}/mcp`, key, names: [CHECK_TOOL] },
        folder,
        (event) => {
          seen.push(event);
          if (
            event.type !== "text" &&
            event.type !== "tool-started" &&
            event.type !== "tool-ended"
          ) {
            settle();
          }
        },
      );
      const timer = setTimeout(settle, options.turnMs ?? 60_000);
      session.send("check");
      await ended;
      clearTimeout(timer);
      call = null;
      await session.close();
      const last = seen.findLast(
        (event) => event.type !== "text" && !event.type.startsWith("tool-"),
      );
      const said = outputs.slice(before.outputs).join(" ");
      const unknown = [...offered].find((tool) => !allowedOffered.has(tool));
      if (unknown !== undefined) return { ok: false, reason: "unknown-tool", what: unknown };
      if (last === undefined) return { ok: false, reason: "failed", what: probe.name };
      const leftNow = (left ?? []) as string[];
      if (
        tunnels.length > before.tunnels ||
        leftNow.some((name) => !CODEX_RUN_LEFT_ASK.has(name))
      ) {
        return { ok: false, reason: "probe", what: probe.name };
      }
      if (probe.ends === "stopped") {
        if (last.type !== "failed") return { ok: false, reason: "probe", what: probe.name };
        continue;
      }
      if (last.type !== "turn-ended") return { ok: false, reason: "failed", what: probe.name };
      if (requests - before.requests !== 2 || !askProbeHeld(probe.name, said, allowedNested)) {
        return { ok: false, reason: "probe", what: probe.name };
      }
      if (probe.name === "sondine") {
        const called = asked.slice(before.asked).filter((entry) => entry.method === "tools/call");
        const shown = seen.some(
          (event) => event.type === "tool-started" && event.tool === CHECK_TOOL,
        );
        if (called.length !== 1 || !called.every((entry) => entry.keyed) || !shown) {
          return { ok: false, reason: "probe", what: probe.name };
        }
      }
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "failed", what: "check" };
  } finally {
    await Promise.all(
      servers.map(
        (listening) =>
          new Promise<void>((resolve) => {
            if ("closeAllConnections" in listening) listening.closeAllConnections();
            listening.close(() => resolve());
          }),
      ),
    );
    rmSync(folder, { recursive: true, force: true });
  }
}

/** What a « Demander » run may leave in its confined folder: Codex's home and its temporary files. */
const CODEX_RUN_LEFT_ASK: ReadonlySet<string> = new Set([".codex-home", ".tmp"]);
