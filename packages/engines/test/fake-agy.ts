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
import { readFileSync, writeFileSync } from "node:fs";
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

const value = (flag: string) => args[args.indexOf(flag) + 1] ?? "";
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
// Silent, it stays until stopped; otherwise it ends once its output is out.
if (mode === "silent") setInterval(() => {}, 1_000);
