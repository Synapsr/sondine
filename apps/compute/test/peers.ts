import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NEMOTRON_CAPABILITIES,
  NEMOTRON_MANIFEST,
  NEMOTRON_RESOURCES,
  type AsrEngine,
  type AsrRequest,
  type AsrResult,
} from "@sondine/engines";
import { createRemoteAsrEngine, type ServerLink } from "@sondine/engines/remote";
import { ClientStore } from "../src/clients.ts";
import { createComputeServer, type ServerEngine } from "../src/server.ts";
import { Sessions } from "../src/sessions.ts";

// A server and a Mac of different releases (ADR 066): compatibility-*.test.ts
// mock one side to its older self.

const heard = (request: AsrRequest): AsrResult => ({
  requestId: request.id,
  text: "bonjour",
  stop: "complete",
  segments: [
    {
      startSec: 0,
      endSec: 0.5,
      text: "bonjour",
      speaker: 0,
      tokens: [{ startSec: 0, endSec: 0.5, text: "bonjour" }],
    },
  ],
  languages: ["fr"],
  provenance: {
    engineId: "test",
    engineVersion: "1",
    runtime: "dicow-worker 1",
    adapterClass: "product",
    modelSha256: "x",
    config: {},
  },
  metrics: { audioMs: 1000, computeMs: 12 },
});

const engine: AsrEngine = {
  manifest: NEMOTRON_MANIFEST,
  capabilities: NEMOTRON_CAPABILITIES,
  resources: NEMOTRON_RESOURCES,
  state: () => "ready",
  pid: () => undefined,
  load: async () => ({ loadMs: 0 }),
  unload: async () => undefined,
  transcribe: async (request) => heard(request),
};

/** A server running `served`, one Mac's link to it, and how to stop it all. */
export async function servePeer(served?: ServerEngine) {
  const state = mkdtempSync(join(tmpdir(), "sondine-compute-"));
  const clients = new ClientStore(state);
  const sessions = new Sessions({ engine, known: (id) => clients.has(id) });
  const server = createComputeServer({
    clients,
    sessions,
    name: "test",
    beta: null,
    pollHoldMs: 50,
    ...(served === undefined ? {} : { engine: served }),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const link: ServerLink = {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    serverKey: clients.key().publicKey.toString("base64url"),
    token: clients.add("own", "mac").token,
  };
  const stop = async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await sessions.stop();
    rmSync(state, { recursive: true, force: true });
  };
  return { link, stop };
}

export const transcribeOnce = (link: ServerLink) =>
  createRemoteAsrEngine({ link, locality: "own", retryMs: 5, patienceMs: 200 }).transcribe({
    id: "r1",
    samples: Int16Array.from({ length: 16_000 }, (_, index) => (index * 7919) % 30_000),
    sampleRate: 16_000,
    speakers: true,
    timestamps: true,
  });
