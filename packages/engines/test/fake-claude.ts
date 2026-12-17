// A stand-in for `claude -p` in stream-json mode, for the Claude adapter's
// tests. Its behaviour comes from FAKE_CLAUDE_MODE:
//
//   normal      answers each message with one Sondine tool call, then text
//   rogue       lists a built-in tool in its init (the tripwire must fire)
//   odd-block   answers with a content block the adapter does not know
//   stubborn    ignores interrupts
//   signed-out  initialize reports no account; a message fails to authenticate
//   old         reports an old version
//   token-only  initialize says only that a token was given, not who (as
//               Claude Code confined with CLAUDE_CODE_OAUTH_TOKEN)
//
// With --json-schema (the journal's text engine), a message gets one
// structured answer: the schema's first property, holding the message's
// length; `rogue` also offers Bash, `server` lists an MCP server, `odd-block`
// answers with an unknown block, `signed-out` fails, `expired` fails with the
// API's 401 (the sign-in expired, and a confined CLI cannot renew it, ADR
// 063), `stubborn` never answers.
//
// FAKE_CLAUDE_RECORD names a file that gets its arguments and whether it
// received SONDINE_TOKEN.
//
// FAKE_CLAUDE_FLAVOR=codex makes it « Codex (labo) », the development
// builds' second provider (ADR 063, SONDINE_DEV_FAKE_PROVIDERS): GPT-like
// models, a lab account, fixed answers marked « (labo) », and for the journal
// an instance of the request's whole schema whose strings say « (labo) ».
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const mode = process.env["FAKE_CLAUDE_MODE"] ?? "normal";
const codex = process.env["FAKE_CLAUDE_FLAVOR"] === "codex";
const REPLY = codex ? "Réponse fixe de Codex (labo)." : "Vous devez rappeler jeudi.";
const WORDS = codex
  ? ["Réponse ", "fixe ", "de ", "Codex ", "(labo)."]
  : ["Vous ", "devez ", "rappeler ", "jeudi."];

/**
 * An instance of a JSON schema, its strings « (labo) »: a journal the lab
 * can read. One item per array (the journal's lines show), the last line
 * cited (`maximum`, past the overlap the journal ignores), null where a
 * value may be null (a date, a voice).
 */
function instance(schema: unknown): unknown {
  if (typeof schema !== "object" || schema === null) return null;
  const node = schema as Record<string, unknown>;
  if (Array.isArray(node["enum"])) return node["enum"][0];
  if ("const" in node) return node["const"];
  for (const key of ["anyOf", "oneOf"]) {
    const options = node[key];
    if (Array.isArray(options) && options.length > 0) {
      const empty = options.some(
        (option) => typeof option === "object" && option !== null && option.type === "null",
      );
      return empty ? null : instance(options[0]);
    }
  }
  const type = Array.isArray(node["type"]) ? node["type"][0] : node["type"];
  switch (type) {
    case "object": {
      const properties = (node["properties"] ?? {}) as Record<string, unknown>;
      const required = Array.isArray(node["required"]) ? (node["required"] as string[]) : [];
      return Object.fromEntries(required.map((key) => [key, instance(properties[key])]));
    }
    case "array": {
      const least = typeof node["minItems"] === "number" ? node["minItems"] : 0;
      const most = typeof node["maxItems"] === "number" ? node["maxItems"] : 1;
      const count = Math.min(Math.max(least, 1), most);
      return Array.from({ length: count }, () => instance(node["items"]));
    }
    case "string":
      return "(labo)".padEnd(typeof node["minLength"] === "number" ? node["minLength"] : 0, ".");
    case "integer":
    case "number":
      return typeof node["maximum"] === "number"
        ? node["maximum"]
        : typeof node["minimum"] === "number"
          ? node["minimum"]
          : 0;
    case "boolean":
      return false;
    default:
      return null;
  }
}
const args = process.argv.slice(2);
function mcpConfigFromDescriptor(): string | null {
  const path = args[args.indexOf("--mcp-config") + 1];
  if (args.indexOf("--mcp-config") === -1 || path === undefined || !path.startsWith("/dev/fd/")) {
    return null;
  }
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

// `sigterm-deaf`: a CLI that ignores SIGTERM and outlives its input, ended
// only by SIGKILL.
if (process.env["FAKE_CLAUDE_MODE"] === "sigterm-deaf") {
  process.on("SIGTERM", () => undefined);
  setInterval(() => undefined, 1_000);
}

const record = process.env["FAKE_CLAUDE_RECORD"];
if (record !== undefined) {
  writeFileSync(
    record,
    JSON.stringify({
      args,
      token: process.env["SONDINE_TOKEN"] ?? null,
      // Whether any variable holds an endpoint key, never which.
      envHasKey: Object.values(process.env).some((value) => value?.startsWith("sdc_") === true),
      // An MCP configuration read from a descriptor, as the real CLI reads it.
      mcpConfig: mcpConfigFromDescriptor(),
      cwd: process.cwd(),
    }),
  );
}
const valueOf = (flag: string) => {
  const index = args.indexOf(flag);
  return index === -1 ? null : (args[index + 1] ?? null);
};
const allowed = (valueOf("--allowedTools") ?? "").split(",").filter((name) => name !== "");
const send = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);

let turn = 0;
let interrupted = false;
let timers: NodeJS.Timeout[] = [];
const later = (ms: number, step: () => void) => timers.push(setTimeout(step, ms));

/** The journal's one-shot request: an answer through the schema's tool. */
function structured(text: string) {
  const schema = JSON.parse(valueOf("--json-schema") ?? "{}") as {
    properties?: Record<string, unknown>;
  };
  send({
    type: "system",
    subtype: "init",
    tools: mode === "rogue" ? ["StructuredOutput", "Bash"] : ["StructuredOutput"],
    mcp_servers: mode === "server" ? [{ name: "elsewhere", status: "connected" }] : [],
    model: "claude-haiku-test",
  });
  // The real CLI works on after its input closes; this one never answers.
  if (mode === "stubborn") {
    setInterval(() => undefined, 1_000);
    return;
  }
  if (mode === "expired") {
    send({
      type: "result",
      subtype: "success",
      is_error: true,
      api_error_status: 401,
      result: "Failed to authenticate. API Error: 401 OAuth token has expired.",
    });
    return;
  }
  if (mode === "signed-out") {
    send({
      type: "assistant",
      message: { content: [{ type: "text", text: "Not logged in" }] },
      error: "authentication_failed",
    });
    send({ type: "result", subtype: "success", is_error: true, result: "Not logged in" });
    return;
  }
  const output = codex
    ? (instance(schema) as Record<string, unknown>)
    : { [Object.keys(schema.properties ?? {})[0] ?? "value"]: text.length };
  send({
    type: "assistant",
    message: {
      content:
        mode === "odd-block"
          ? [{ type: "web_fetch_tool_result" }]
          : [{ type: "tool_use", name: "StructuredOutput", input: output }],
    },
  });
  send({
    type: "result",
    subtype: "success",
    is_error: false,
    stop_reason: "tool_use",
    duration_ms: 1_200,
    duration_api_ms: 1_100,
    usage: { input_tokens: 2, cache_creation_input_tokens: 40, output_tokens: 7 },
    modelUsage: { "claude-haiku-test": {} },
    result: JSON.stringify(output),
    structured_output: output,
  });
}

function answer(text: string) {
  if (valueOf("--json-schema") !== null) {
    structured(text);
    return;
  }
  turn += 1;
  interrupted = false;
  const id = `msg_${turn}`;
  send({
    type: "system",
    subtype: "init",
    tools: mode === "rogue" ? [...allowed, "Bash"] : allowed,
    mcp_servers: allowed.length === 0 ? [] : [{ name: "sondine", status: "connected" }],
  });
  if (mode === "signed-out") {
    send({
      type: "assistant",
      message: { id, content: [{ type: "text", text: "Not logged in" }] },
      error: "authentication_failed",
    });
    send({ type: "result", subtype: "success", is_error: true, result: "Failed to authenticate" });
    return;
  }
  if (mode === "odd-block") {
    send({ type: "assistant", message: { id, content: [{ type: "web_fetch_tool_result" }] } });
    return;
  }
  send({ type: "stream_event", event: { type: "message_start", message: { id } } });
  if (allowed.length > 0) {
    send({
      type: "assistant",
      message: {
        id,
        content: [
          {
            type: "tool_use",
            id: `toolu_${turn}`,
            name: allowed[0],
            input: { text: text.slice(0, 20) },
          },
        ],
      },
    });
    send({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: `toolu_${turn}`,
            content: [{ type: "text", text: "{}" }],
          },
        ],
      },
    });
  }
  const id2 = `msg_${turn}b`;
  send({ type: "stream_event", event: { type: "message_start", message: { id: id2 } } });
  for (const word of WORDS) {
    later(mode === "stubborn" ? 300 : 5, () => {
      if (interrupted) return;
      send({
        type: "stream_event",
        event: { type: "content_block_delta", delta: { type: "text_delta", text: word } },
      });
    });
  }
  later(mode === "stubborn" ? 10_000 : 40, () => {
    if (interrupted) return;
    send({
      type: "assistant",
      message: { id: id2, content: [{ type: "text", text: REPLY }] },
    });
    send({
      type: "result",
      subtype: "success",
      is_error: false,
      result: REPLY,
    });
  });
}

/** « Codex (labo) »'s models: names like OpenAI's, nothing behind them. */
const CODEX_MODELS = [
  {
    value: "gpt-5.5",
    resolvedModel: "gpt-5.5",
    displayName: "GPT-5.5 (labo)",
    description: "GPT-5.5 (labo)",
    supportsEffort: true,
    supportedEffortLevels: ["low", "medium", "high"],
  },
  {
    value: "gpt-5.5-mini",
    resolvedModel: "gpt-5.5-mini",
    displayName: "GPT-5.5 mini (labo)",
    description: "GPT-5.5 mini (labo)",
    supportsEffort: true,
    supportedEffortLevels: ["low", "medium"],
  },
];

createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line) as {
    type: string;
    request_id?: string;
    request?: { subtype: string };
    message?: { content: string };
  };
  if (message.type === "control_request" && message.request?.subtype === "initialize") {
    send({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: message.request_id,
        response: {
          claude_code_version: mode === "old" ? "2.0.1" : "2.1.400",
          account:
            mode === "signed-out"
              ? {}
              : mode === "token-only"
                ? // Given CLAUDE_CODE_OAUTH_TOKEN alone, as when confined (ADR 063).
                  { tokenSource: "CLAUDE_CODE_OAUTH_TOKEN", apiProvider: "firstParty" }
                : codex
                  ? {
                      email: "labo@exemple.fr",
                      subscriptionType: "ChatGPT (labo)",
                      apiProvider: "firstParty",
                    }
                  : {
                      email: "teo@example.com",
                      subscriptionType: "Claude Max",
                      apiProvider: "firstParty",
                    },
          models: codex
            ? CODEX_MODELS
            : [
                {
                  value: "default",
                  resolvedModel: "claude-opus",
                  displayName: "Default (recommended)",
                  description: "Opus",
                  supportsEffort: true,
                  supportedEffortLevels: ["low", "medium", "high"],
                },
                {
                  value: "opus",
                  resolvedModel: "claude-opus",
                  displayName: "Opus",
                  description: "Opus",
                  supportsEffort: true,
                  supportedEffortLevels: ["low", "medium", "high"],
                },
                {
                  value: "haiku",
                  resolvedModel: "claude-haiku",
                  displayName: "Haiku",
                  description: "Fast",
                  supportsEffort: false,
                },
              ],
        },
      },
    });
    return;
  }
  if (message.type === "control_request" && message.request?.subtype === "interrupt") {
    send({
      type: "control_response",
      response: { subtype: "success", request_id: message.request_id },
    });
    if (mode === "stubborn") return;
    interrupted = true;
    for (const timer of timers) clearTimeout(timer);
    timers = [];
    send({ type: "result", subtype: "error_during_execution", is_error: true, result: "" });
    return;
  }
  if (message.type === "user") answer(message.message?.content ?? "");
});
