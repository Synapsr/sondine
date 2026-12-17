// Antigravity's gate in a process of its own, for its tests: started against
// a test's imitation (GATE_UPSTREAM for the service, GATE_RELAY for the
// relayed hosts), it prints one line with its port, its URLs and its
// certificate, then one line per refusal; it ends when its input closes.
// Run in a folder of the test's (its cwd, HOME and TMPDIR), so the test can
// show it wrote nothing there and printed nothing but this.
import { startAntigravityGate } from "../src/assistants/antigravity-gate.ts";

const upstream = process.env["GATE_UPSTREAM"] ?? "";
const relay = process.env["GATE_RELAY"] ?? "";
const gate = await startAntigravityGate({
  allowedTools: new Set((process.env["GATE_TOOLS"] ?? "").split(",").filter(Boolean)),
  ...(process.env["GATE_IDLE_MS"] === undefined
    ? {}
    : { upstreamIdleMs: Number(process.env["GATE_IDLE_MS"]) }),
  ...(process.env["GATE_MCP_URL"] === undefined
    ? {}
    : {
        mcp: {
          url: process.env["GATE_MCP_URL"],
          key: process.env["GATE_MCP_KEY"] ?? "",
          server: "sondine",
          tools: new Set((process.env["GATE_MCP_TOOLS"] ?? "").split(",").filter(Boolean)),
        },
      }),
  upstream,
  relayUpstream: () => relay,
  refused: (reason) => process.stdout.write(`${JSON.stringify({ refused: reason })}\n`),
});
process.stdout.write(
  `${JSON.stringify({ port: gate.port, baseUrl: gate.baseUrl, proxyUrl: gate.proxyUrl, certificate: gate.certificate })}\n`,
);
process.stdin.resume();
process.stdin.on("end", () => {
  void gate.close().then(() => process.exit(0));
});
