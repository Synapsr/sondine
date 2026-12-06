// A stand-in for Antigravity's `agy`, for the Antigravity adapter's tests.
// `--version` prints a version (FAKE_AGY_VERSION); `models` lists two
// models, or says nobody is signed in (FAKE_AGY_MODE=signed-out). In print
// mode with `--input-format stream-json`, it reads one message on stdin and
// answers as `agy --output-format stream-json` does, by FAKE_AGY_MODE:
//
//   normal      the agent's `finish` with the schema's first property, the message's length
//   response    no structured output: the answer as JSON in `response` alone
//   tool        a tool step (`run_command`) before the answer: the tripwire must fire
//   bare-tool   a tool step that names no call (no `tool_info`)
//   tool-info   an answer step that carries `tool_info`
//   subagent    a step that carries `subagent_info`
//   other-agent the init names another agent (not found, fallen back to the default)
//   odd-event   an event the adapter does not know
//   error       a failed result, its words quoting the message
//   no-answer   a result with no structured output and text that is not JSON
//   silent      never answers
//
// FAKE_AGY_RECORD names a file that gets its arguments, the message read,
// and the agent file and schema file found in HOME and in the folder.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const mode = process.env["FAKE_AGY_MODE"] ?? "normal";
const args = process.argv.slice(2);
const out = (event: string, payload: unknown) =>
  process.stdout.write(`${JSON.stringify({ event, [event]: payload })}\n`);

if (args[0] === "--version") {
  process.stdout.write(`${process.env["FAKE_AGY_VERSION"] ?? "1.5.16"}\n`);
  process.exit(0);
}
if (args[0] === "models") {
  // Asked for its models: said in a file, when the test wants to know.
  const marked = process.env["FAKE_AGY_MARK"];
  if (marked !== undefined) writeFileSync(marked, "models");
  if (mode === "signed-out") {
    process.stderr.write("Error: authentication required. Run 'agy' to log in, then retry.\n");
    process.exit(1);
  }
  process.stderr.write("Fetching available models...\n");
  process.stdout.write(
    "gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-low\tGemini 4 Neon (Low)\n",
  );
  process.exit(0);
}

const value = (flag: string) => (args.includes(flag) ? (args[args.indexOf(flag) + 1] ?? "") : "");
const agentName = value("--agent");
const read = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};
const agent = read(
  join(process.env["HOME"] ?? "", ".gemini", "config", "agents", `${agentName}.md`),
);
const schema = JSON.parse(read(value("--json-schema")) ?? "{}") as {
  properties?: Record<string, unknown>;
};

// « Demander » (FAKE_AGY_MODE `ask-…`): one turn per message line, the
// session's call to Sondine's tool first, then the answer. Each start, its
// arguments, the agent and the MCP configuration found are appended to
// FAKE_AGY_RECORD, one JSON line each (its pid too), and each message read.
//
//   ask-normal       Sondine's `search_transcripts`, then the answer
//   ask-other-server `call_mcp_tool` on another server
//   ask-other-tool   `call_mcp_tool` for a tool not the session's
//   ask-builtin      a tool step of its own (`run_command`)
//   ask-subagent     a step carrying `subagent_info`
//   ask-read-resource `read_resource` on Sondine's server, not `call_mcp_tool`
//   ask-failed       a failed turn the adapter cannot name
//   ask-other-agent  its init names another agent (not found, fallen back to the default)
//   ask-error        a failed turn (`RESOURCE_EXHAUSTED`)
//   ask-stall        never answers; SIGINT ends the turn « interrupted » and the CLI
const askMode = mode.startsWith("ask-") ? mode.slice(4) : null;
if (askMode !== null) {
  process.on("SIGINT", () => {
    process.stderr.write("error: interrupted\n");
    result("ERROR", { error: "interrupted" });
    process.exitCode = 1;
    setTimeout(() => process.exit(1), Number(process.env["FAKE_AGY_SLOW_EXIT"] ?? "50"));
  });
  // Slow to end (FAKE_AGY_SLOW_EXIT ms after SIGTERM): what waits for its exit shows.
  const slow = Number(process.env["FAKE_AGY_SLOW_EXIT"] ?? "0");
  if (slow > 0) process.on("SIGTERM", () => setTimeout(() => process.exit(0), slow));
  const record = process.env["FAKE_AGY_RECORD"];
  if (record !== undefined) {
    appendFileSync(
      record,
      `${JSON.stringify({
        pid: process.pid,
        startedAt: Date.now(),
        args,
        agent,
        mcp: read(join(process.env["HOME"] ?? "", ".gemini", "config", "mcp_config.json")),
      })}\n`,
    );
  }
  if (record !== undefined) {
    process.on("exit", () =>
      appendFileSync(record, `${JSON.stringify({ exited: process.pid, at: Date.now() })}\n`),
    );
  }
  const conversation = value("--conversation") || "c0ffee";
  let step = 0;
  let introduced = false;
  const update = (fields: Record<string, unknown>) =>
    out("step_update", { conversation_id: conversation, step_index: step++, ...fields });
  const result = (status: string, extra: Record<string, unknown> = {}) =>
    out("result", { conversation_id: conversation, status, response: "", ...extra });
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    const text = (JSON.parse(line) as { message: { content: string } }).message.content;
    if (record !== undefined) appendFileSync(record, `${JSON.stringify({ message: text })}\n`);
    if (!introduced) {
      introduced = true;
      out("init", {
        cwd: process.cwd(),
        agent: askMode === "other-agent" ? "default" : agentName,
        tools: ["call_mcp_tool"],
      });
    }
    update({ state: "DONE", step_type: "user_input" });
    if (value("--conversation") !== "" && step === 1) {
      update({ state: "DONE", step_type: "system_message" });
    }
    if (askMode === "stall") return;
    if (askMode === "error") return result("ERROR", { error: `RESOURCE_EXHAUSTED « ${text} »` });
    if (askMode === "failed") return result("ERROR", { error: `something odd about « ${text} »` });
    if (askMode === "subagent") {
      update({ state: "ACTIVE", step_type: "agent_response", subagent_info: { subagents: [] } });
    } else if (askMode === "builtin") {
      update({
        state: "ACTIVE",
        step_type: "tool",
        tool_name: "run_command",
        tool_info: { name: "run_command", parameters: { CommandLine: "ls" } },
      });
    } else {
      const parameters = {
        ServerName: askMode === "other-server" ? "other" : "sondine",
        ToolName: askMode === "other-tool" ? "delete_everything" : "search_transcripts",
        Arguments: { text: "vélo" },
      };
      const index = step;
      const call = (state: string) =>
        out("step_update", {
          conversation_id: conversation,
          step_index: index,
          state,
          step_type: "tool",
          tool_name: askMode === "read-resource" ? "read_resource" : "call_mcp_tool",
          tool_info: {
            name: askMode === "read-resource" ? "read_resource" : "call_mcp_tool",
            parameters,
          },
        });
      step += 1;
      call("ACTIVE");
      call("DONE");
    }
    update({ state: "ACTIVE", step_type: "agent_response", text_delta: "Alice " });
    update({ state: "DONE", step_type: "agent_response", text_delta: "va acheter un vélo." });
    result("SUCCESS", { response: "Alice va acheter un vélo." });
  });
} else {
  const lines = createInterface({ input: process.stdin });
  lines.once("line", (line) => {
    const message = (JSON.parse(line) as { message: { content: string } }).message.content;
    const record = process.env["FAKE_AGY_RECORD"];
    if (record !== undefined) {
      writeFileSync(record, JSON.stringify({ args, message, agent, schema }));
    }
    if (mode === "silent") return;
    const conversation = "c0ffee";
    out("init", {
      cwd: process.cwd(),
      agent: mode === "other-agent" ? "default" : agentName,
      tools: ["finish", "manage_task", "run_command"],
      permission_mode: "request-review",
    });
    const step = (index: number, fields: Record<string, unknown>) =>
      out("step_update", { conversation_id: conversation, step_index: index, ...fields });
    step(0, { state: "DONE", step_type: "user_input" });
    if (mode === "odd-event") out("future_thing", {});
    if (mode === "tool") {
      step(1, {
        state: "ACTIVE",
        step_type: "tool",
        tool_name: "run_command",
        tool_info: { name: "run_command", parameters: { CommandLine: "ls" } },
      });
    }
    if (mode === "bare-tool") step(1, { state: "ACTIVE", step_type: "tool" });
    if (mode === "tool-info") {
      step(1, { state: "ACTIVE", step_type: "agent_response", tool_info: { name: "run_command" } });
    }
    if (mode === "subagent") {
      step(1, { state: "ACTIVE", step_type: "agent_response", subagent_info: { subagents: [] } });
    }
    step(2, { state: "ACTIVE", step_type: "agent_response", text_delta: "…" });
    const key = Object.keys(schema.properties ?? {})[0] ?? "count";
    const answer = { [key]: message.length };
    if (mode === "error") {
      out("result", {
        conversation_id: conversation,
        status: "ERROR",
        response: "",
        error: `API error: RESOURCE_EXHAUSTED for « ${message} »`,
        usage: { input_tokens: 0, output_tokens: 0 },
      });
      return;
    }
    step(3, { state: "DONE", step_type: "finish" });
    out("result", {
      conversation_id: conversation,
      status: "SUCCESS",
      response: mode === "no-answer" ? "Pas du JSON." : `${JSON.stringify(answer)}\n`,
      num_turns: 1,
      ...(mode === "normal" ? { structured_output: answer } : {}),
      usage: { input_tokens: 12, output_tokens: 3 },
    });
  });
}

// Silent, it stays until stopped; otherwise it ends once its output is out.
if (mode === "silent") setInterval(() => {}, 1_000);
