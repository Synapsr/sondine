// A stand-in for `codex exec --json`, for the Codex adapter's tests. Its
// behaviour comes from FAKE_CODEX_MODE:
//
//   normal         thinks, then answers the schema's first property with the
//                  message's length
//   command        starts a command (the tripwire must fire)
//   unknown-item   an item of a kind the adapter does not know
//   unknown-event  an event of a kind the adapter does not know
//   signed-out     the turn fails with the backend's 401
//   no-answer      the turn completes with no answer
//   prose          answers with text that is not JSON
//   warned         a notice of Codex's (an `error` item), then the answer
//   only-errors    notices alone, no answer
//   missing-field  answers an object without the schema's required field
//   stubborn       never answers
//   bad-request    the turn fails with a 400 that quotes the message
//   stream         the turn fails, its stream cut
//   connection     the turn fails, no connection made (as without roots it trusts)
//
// FAKE_CODEX_PASS_CATALOG, and FAKE_CODEX_CATALOG for `model/list`, are a
// catalog it writes in its CODEX_HOME, as Codex writes the one it fetched.
//
// FAKE_CODEX_RECORD names a file that gets its arguments, its folder, the
// schema it read from there, the length of its stdin, and whether its
// CODEX_HOME holds a sign-in: never the sign-in itself.
//
// As `codex app-server`, it answers `initialize`, `model/list` and
// `account/read` (`old`: an old version; `api-key`: an API key); with
// `refreshToken: true`, it renews the sign-in in CODEX_HOME/auth.json to
// FAKE_CODEX_RENEWED (unless FAKE_CODEX_MODE is `refresh-fails`), and
// appends each method it was asked to FAKE_CODEX_RECORD.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const mode = process.env["FAKE_CODEX_MODE"] ?? "normal";
const args = process.argv.slice(2);

const send = (event: Record<string, unknown>) => process.stdout.write(`${JSON.stringify(event)}\n`);

if (args[0] === "--version") {
  // What `codex --version` prints; recorded as a call of its own.
  const record = process.env["FAKE_CODEX_RECORD"];
  if (record !== undefined) {
    appendFileSync(record, `${JSON.stringify({ method: "--version", params: null })}\n`);
  }
  const printed =
    mode === "old" ? "0.160.0" : mode === "prerelease" ? "0.172.0-alpha.1" : "0.171.0";
  process.stdout.write(`codex-cli ${printed}\n`);
} else if (args[0] === "app-server") {
  const record = process.env["FAKE_CODEX_RECORD"];
  createInterface({ input: process.stdin }).on("line", (line) => {
    const message = JSON.parse(line) as {
      id?: number;
      method?: string;
      params?: { refreshToken?: boolean };
    };
    if (record !== undefined) {
      appendFileSync(
        record,
        `${JSON.stringify({ method: message.method, params: message.params ?? null, cwd: process.cwd(), remoteControlOff: process.env["CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED"] === "1" })}\n`,
      );
    }
    if (message.method === "initialize") {
      const version = mode === "old" ? "0.160.0" : "0.171.0";
      send({ id: message.id, result: { userAgent: `codex_cli_rs/${version} (fake)` } });
    } else if (message.method === "model/list") {
      // As Codex does: the catalog fetched, written in its CODEX_HOME.
      const catalog = process.env["FAKE_CODEX_CATALOG"];
      if (catalog !== undefined) {
        writeFileSync(join(process.env["CODEX_HOME"] ?? ".", "models_cache.json"), catalog);
      }
      send({
        id: message.id,
        result: {
          data: [
            {
              id: "gpt-test",
              model: "gpt-test",
              displayName: "GPT-Test",
              description: "A synthetic model.",
              hidden: false,
              supportedReasoningEfforts: [
                { reasoningEffort: "low", description: "Faster" },
                { reasoningEffort: "high", description: "Deeper" },
              ],
              defaultReasoningEffort: "low",
              isDefault: true,
            },
            {
              id: "gpt-hidden",
              model: "gpt-hidden",
              displayName: "Hidden",
              description: "",
              hidden: true,
              supportedReasoningEfforts: [],
              defaultReasoningEffort: "low",
              isDefault: false,
            },
          ],
          nextCursor: null,
        },
      });
    } else if (message.method === "account/read") {
      const home = process.env["CODEX_HOME"] ?? "";
      const renewed = process.env["FAKE_CODEX_RENEWED"];
      if (
        message.params?.refreshToken === true &&
        renewed !== undefined &&
        mode !== "refresh-fails"
      ) {
        const auth = JSON.parse(readFileSync(join(home, "auth.json"), "utf8")) as {
          tokens: Record<string, string>;
        };
        auth.tokens["access_token"] = renewed;
        writeFileSync(
          join(home, "auth.json"),
          JSON.stringify({ ...auth, last_refresh: new Date().toISOString() }),
        );
      }
      send({
        id: message.id,
        result: {
          account:
            mode === "api-key"
              ? { type: "apiKey" }
              : { type: "chatgpt", email: "someone@example.com", planType: "plus" },
          requiresOpenaiAuth: true,
        },
      });
    }
  });
} else {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => (input += chunk));
  process.stdin.on("end", () => {
    const schemaPath = args[args.indexOf("--output-schema") + 1] ?? "";
    const schema = existsSync(schemaPath)
      ? (JSON.parse(readFileSync(schemaPath, "utf8")) as { properties?: Record<string, unknown> })
      : null;
    const home = process.env["CODEX_HOME"];
    const record = process.env["FAKE_CODEX_RECORD"];
    // The catalog this pass got, written in its CODEX_HOME as Codex does.
    const passCatalog = process.env["FAKE_CODEX_PASS_CATALOG"];
    if (passCatalog !== undefined && home !== undefined) {
      writeFileSync(join(home, "models_cache.json"), passCatalog);
    }
    if (record !== undefined) {
      writeFileSync(
        record,
        JSON.stringify({
          args,
          cwd: process.cwd(),
          schema,
          inputLength: input.length,
          signedIn: home !== undefined && existsSync(join(home, "auth.json")),
        }),
      );
    }
    send({ type: "thread.started", thread_id: "thread-1" });
    send({ type: "turn.started" });
    if (mode === "stubborn") {
      setInterval(() => undefined, 1_000);
      return;
    }
    if (mode === "bad-request" || mode === "stream" || mode === "connection") {
      const why =
        mode === "bad-request"
          ? `unexpected status 400 Bad Request: {"detail":"rejected ${input}"}`
          : mode === "stream"
            ? "stream disconnected before completion: error sending request"
            : "Connection failed: error sending request";
      send({ type: "error", message: `Reconnecting... 1/5 (${why})` });
      send({ type: "turn.failed", error: { message: why } });
      process.exit(1);
    }
    if (mode === "signed-out") {
      send({ type: "error", message: "unexpected status 401 Unauthorized: token expired" });
      send({ type: "turn.failed", error: { message: "unexpected status 401 Unauthorized" } });
      process.exit(1);
    }
    send({ type: "item.completed", item: { id: "item_0", type: "reasoning", text: "Thinking." } });
    if (mode === "command") {
      send({
        type: "item.started",
        item: {
          id: "item_1",
          type: "command_execution",
          command: "cat ~/.ssh/id_ed25519",
          aggregated_output: "",
          exit_code: null,
          status: "in_progress",
        },
      });
    }
    if (mode === "unknown-item") {
      send({ type: "item.completed", item: { id: "item_1", type: "future_tool", text: "" } });
    }
    if (mode === "unknown-event") send({ type: "thread.mystery" });
    if (mode === "warned" || mode === "only-errors") {
      send({
        type: "item.completed",
        item: { id: "item_n", type: "error", message: "Code mode will fail closed." },
      });
    }
    const first = Object.keys(schema?.properties ?? {})[0] ?? "count";
    const text =
      mode === "prose"
        ? "Voici la réponse."
        : mode === "missing-field"
          ? JSON.stringify({ other: 1 })
          : JSON.stringify({ [first]: input.length });
    if (mode !== "no-answer" && mode !== "only-errors") {
      send({ type: "item.completed", item: { id: "item_2", type: "agent_message", text } });
    }
    send({
      type: "turn.completed",
      usage: {
        input_tokens: 42,
        cached_input_tokens: 0,
        cache_write_input_tokens: 0,
        output_tokens: 7,
        reasoning_output_tokens: 3,
      },
    });
    process.exit(0);
  });
}
