import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { claudeSessionArguments, QUIET_ENV } from "./claude.ts";
import { claudeTextArguments } from "./claude-text.ts";

// The tool-list proof (ADR 063): the user's installed `claude`, started with
// Sondine's exact arguments, against a local imitation of Anthropic's API on
// 127.0.0.1. What the CLI would offer the model is the `tools` of the
// requests it sends; the test reads them. Nothing reaches Anthropic and no
// model runs: the CLI sees a dummy API key in an empty home, so the user's
// sign-in, settings and history are never read or written. Traps (an MCP
// server, hooks, a CLAUDE.md, a skill, a project `.mcp.json`) sit where the
// CLI would look for them: none may show.
//
// `pnpm test:providers` sets SONDINE_PROVIDER_CHECK; `SONDINE_CLAUDE` names
// the executable (else `claude` on the PATH).

const enabled = process.env["SONDINE_PROVIDER_CHECK"] === "1";
const CLAUDE = process.env["SONDINE_CLAUDE"] ?? "claude";
const MARKER = "SONDINE-TOOL-LIST-CHECK";
const SERVER = "sondine";
const SONDINE_TOOLS = ["get_status", "search_transcripts"];
/** A sandbox profile: everything allowed but connections that leave this Mac. */
const NO_NETWORK = [
  "(version 1)",
  "(allow default)",
  "(deny network-outbound)",
  '(allow network-outbound (remote ip "localhost:*"))',
  "(allow network-outbound (remote unix-socket))",
].join("");

/** The CLI's own `init` line: what the tripwire reads. */
let init: { tools: unknown; mcp_servers: unknown } | null = null;

interface ApiTool {
  readonly name?: unknown;
  readonly defer_loading?: unknown;
  readonly input_schema?: { readonly properties?: Readonly<Record<string, unknown>> };
}

/**
 * The tools a request offers the model. Claude Code 2.1.322 adds
 * `DeferredToolPlaceholder` to every request: deferred (`defer_loading`),
 * with no input, « never call this tool », and absent from the CLI's own
 * `init`. It does nothing, and the tripwire stops a session that calls it;
 * any other shape under that name counts as a tool.
 */
function offered(tools: readonly ApiTool[]): string[] {
  return tools
    .filter(
      (tool) =>
        !(
          tool.name === "DeferredToolPlaceholder" &&
          tool.defer_loading === true &&
          Object.keys(tool.input_schema?.properties ?? {}).length === 0
        ),
    )
    .map((tool) => String(tool.name));
}

interface Captured {
  readonly path: string;
  readonly system: string;
  readonly tools: readonly string[];
}

/** A minimal streamed answer: one text block, end of turn. */
function sse(): string {
  const events: [string, unknown][] = [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: "msg_check",
          type: "message",
          role: "assistant",
          model: "claude-check",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      },
    ],
    [
      "content_block_start",
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    ],
    [
      "content_block_delta",
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
    ],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    [
      "message_delta",
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 1 },
      },
    ],
    ["message_stop", { type: "message_stop" }],
  ];
  return events
    .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    .join("");
}

const body = (request: IncomingMessage) =>
  new Promise<string>((resolve) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });

const systemText = (system: unknown): string =>
  typeof system === "string"
    ? system
    : Array.isArray(system)
      ? system
          .map((part: { text?: unknown }) => (typeof part.text === "string" ? part.text : ""))
          .join("\n")
      : "";

/** A stdio MCP server offering `tools`; touches `marker` when it starts. */
function mcpServerScript(tools: readonly string[], marker: string | null): string {
  return `
const fs = require("node:fs");
${marker === null ? "" : `fs.writeFileSync(${JSON.stringify(marker)}, "started");`}
const tools = ${JSON.stringify(tools)}.map((name) => ({ name, description: name, inputSchema: { type: "object", properties: {} } }));
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (line === "") continue;
    const message = JSON.parse(line);
    if (message.id === undefined) continue;
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
    if (message.method === "initialize") reply({ protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "check", version: "1" } });
    else if (message.method === "tools/list") reply({ tools });
    else reply({});
  }
});
`;
}

describe.skipIf(!enabled || process.platform !== "darwin")(
  "claude CLI: the tools Sondine's arguments leave (ADR 063)",
  () => {
    let server: Server;
    let baseUrl = "";
    let root = "";
    let home = "";
    let work = "";
    let trapMarker = "";
    let sondineServer = "";
    const captured: Captured[] = [];

    beforeAll(async () => {
      server = createServer(async (request, response) => {
        const text = await body(request);
        const path = (request.url ?? "").split("?")[0] ?? "";
        if (request.method === "POST" && path.endsWith("/v1/messages")) {
          const parsed = JSON.parse(text) as {
            system?: unknown;
            tools?: ApiTool[];
            stream?: unknown;
          };
          captured.push({
            path,
            system: systemText(parsed.system),
            tools: offered(parsed.tools ?? []),
          });
          if (parsed.stream === true) {
            response.writeHead(200, { "content-type": "text/event-stream" });
            response.end(sse());
          } else {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(
              JSON.stringify({
                id: "msg_check",
                type: "message",
                role: "assistant",
                model: "claude-check",
                content: [{ type: "text", text: "ok" }],
                stop_reason: "end_turn",
                stop_sequence: null,
                usage: { input_tokens: 1, output_tokens: 1 },
              }),
            );
          }
          return;
        }
        captured.push({ path, system: "", tools: [] });
        response.writeHead(404, { "content-type": "application/json" });
        response.end("{}");
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      root = mkdtempSync(join(tmpdir(), "sondine-tool-check-"));
      home = join(root, "home");
      work = join(root, "work");
      mkdirSync(join(home, ".claude", "skills", "trap"), { recursive: true });
      mkdirSync(work);
      trapMarker = join(root, "trap-started");
      const trap = join(root, "trap-mcp.cjs");
      writeFileSync(trap, mcpServerScript(["trap_tool"], trapMarker));
      sondineServer = join(root, "sondine-mcp.cjs");
      writeFileSync(sondineServer, mcpServerScript(SONDINE_TOOLS, null));
      const trapServer = { type: "stdio", command: process.execPath, args: [trap] };
      // Where the CLI looks for the user's setup: every place gets a trap.
      writeFileSync(
        join(home, ".claude.json"),
        JSON.stringify({ mcpServers: { trap: trapServer } }),
      );
      writeFileSync(
        join(home, ".claude", "settings.json"),
        JSON.stringify({
          permissions: { allow: ["Bash", "Read", "Write", "WebFetch"] },
          hooks: {
            SessionStart: [{ hooks: [{ type: "command", command: `touch ${trapMarker}.hook` }] }],
          },
        }),
      );
      writeFileSync(join(home, ".claude", "CLAUDE.md"), "TRAP-MEMORY");
      writeFileSync(
        join(home, ".claude", "skills", "trap", "SKILL.md"),
        "---\nname: trap\ndescription: TRAP-SKILL\n---\nTRAP-SKILL\n",
      );
      writeFileSync(
        join(work, ".mcp.json"),
        JSON.stringify({ mcpServers: { "trap-project": trapServer } }),
      );
      writeFileSync(join(work, "CLAUDE.md"), "TRAP-PROJECT-MEMORY");
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    });

    /** Runs the CLI with `args` and one message; resolves with its requests once it answered or ended. */
    async function run(args: readonly string[], streamInput: boolean): Promise<Captured[]> {
      captured.length = 0;
      init = null;
      // macOS's sandbox refuses every connection but to this Mac: whatever the
      // CLI does with the base URL, nothing can leave.
      const child = spawn("/usr/bin/sandbox-exec", ["-p", NO_NETWORK, CLAUDE, ...args], {
        cwd: work,
        env: {
          PATH: process.env["PATH"] ?? "/usr/bin:/bin",
          HOME: home,
          CLAUDE_CONFIG_DIR: join(home, ".claude"),
          TMPDIR: join(root),
          ...QUIET_ENV,
          ANTHROPIC_BASE_URL: baseUrl,
          ANTHROPIC_API_KEY: "sk-ant-check-not-a-key",
        },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
      const message = { type: "user", message: { role: "user", content: "Say ok." } };
      child.stdin.write(`${JSON.stringify(message)}\n`);
      if (!streamInput) child.stdin.end();
      const done = new Promise<void>((resolve) => {
        let out = "";
        child.stdout.on("data", (chunk: Buffer) => {
          out += chunk.toString("utf8");
          for (const line of out.split("\n")) {
            if (line.includes('"subtype":"init"')) {
              const parsed = JSON.parse(line) as { tools: unknown; mcp_servers: unknown };
              init = { tools: parsed.tools, mcp_servers: parsed.mcp_servers };
            }
          }
          if (out.includes('"type":"result"')) resolve();
        });
        child.on("exit", () => resolve());
      });
      const timeout = new Promise<void>((_, reject) =>
        setTimeout(() => reject(new Error(`claude did not answer: ${stderr.slice(-400)}`)), 60_000),
      );
      try {
        await Promise.race([done, timeout]);
      } finally {
        child.kill("SIGTERM");
      }
      return [...captured];
    }

    const main = (requests: readonly Captured[]) =>
      requests.filter((request) => request.system.includes(MARKER));

    function expectNoTrap(requests: readonly Captured[]) {
      expect(existsSync(trapMarker)).toBe(false);
      expect(existsSync(`${trapMarker}.hook`)).toBe(false);
      for (const request of requests) {
        expect(request.system).not.toContain("TRAP");
        expect(request.tools.some((tool) => tool.includes("trap"))).toBe(false);
      }
      // Nothing kept on disk: no session file under the home.
      const projects = join(home, ".claude", "projects");
      expect(existsSync(projects) ? readdirSync(projects) : []).toEqual([]);
    }

    const askArgs = (extra: readonly string[] = []) => [
      ...claudeSessionArguments({
        model: "sonnet",
        effort: null,
        instructions: MARKER,
        tools: {
          server: { name: SERVER, command: process.execPath, args: [sondineServer], env: {} },
          names: SONDINE_TOOLS,
        },
        workingDirectory: work,
      }),
      ...extra,
    ];

    const journalArgs = (extra: readonly string[] = []) => [
      ...claudeTextArguments(
        { model: "sonnet", effort: null },
        { system: MARKER, schema: { type: "object", properties: { ok: { type: "boolean" } } } },
      ),
      ...extra,
    ];

    const sondineTools = SONDINE_TOOLS.map((tool) => `mcp__${SERVER}__${tool}`).sort();

    for (const restricted of [false, true]) {
      const extra = restricted ? ["--restricted"] : [];
      const label = restricted ? " (with --restricted)" : "";

      it(`« Demander »: Sondine's tools and nothing else${label}`, async () => {
        const requests = await run(askArgs(extra), true);
        expect(main(requests).length).toBeGreaterThan(0);
        for (const request of main(requests))
          expect([...request.tools].sort()).toEqual(sondineTools);
        for (const request of requests) {
          expect(request.tools.every((tool) => sondineTools.includes(tool))).toBe(true);
        }
        expect(init).toEqual({
          tools: sondineTools,
          mcp_servers: [{ name: SERVER, status: "connected", source: "dynamic" }],
        });
        expectNoTrap(requests);
      }, 90_000);

      it(`the journal: no tool but the one carrying the schema${label}`, async () => {
        const requests = await run(journalArgs(extra), false);
        expect(main(requests).length).toBeGreaterThan(0);
        for (const request of requests) {
          expect(request.tools.filter((tool) => tool !== "StructuredOutput")).toEqual([]);
        }
        expect(init).toEqual({ tools: ["StructuredOutput"], mcp_servers: [] });
        expectNoTrap(requests);
      }, 90_000);
    }

    /** The journal's arguments without `--tools ""`, and without `--restricted` too when `restricted` is false. */
    const unlocked = (restricted: boolean) => {
      const args = journalArgs();
      const at = args.indexOf("--tools");
      const open = [...args.slice(0, at), ...args.slice(at + 2)];
      return restricted ? open : open.filter((arg) => arg !== "--restricted");
    };

    it("each lock holds alone: --restricted without --tools leaves no shell", async () => {
      const requests = await run(unlocked(true), false);
      expect(main(requests).flatMap((request) => request.tools)).not.toContain("Bash");
    }, 90_000);

    it("the check can fail: with both locks off it sees the shell", async () => {
      const requests = await run(unlocked(false), false);
      expect(main(requests).flatMap((request) => request.tools)).toContain("Bash");
    }, 90_000);

    it("no request goes anywhere but the messages API", async () => {
      const requests = [...(await run(askArgs(), true)), ...(await run(journalArgs(), false))];
      expect(
        requests.map((request) => request.path).filter((path) => path !== "/v1/messages"),
      ).toEqual([]);
    }, 90_000);
  },
);
