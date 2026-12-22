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
import { createRemoteAsrEngine, type QuotaPlan, type ServerLink } from "@sondine/engines/remote";
import { ClientStore } from "../src/clients.ts";
import { createComputeServer, type ServerEngine } from "../src/server.ts";
import { Sessions } from "../src/sessions.ts";

// A server and a Mac of different releases (ADR 066): compatibility-*.test.ts
// mock one side to its older self.

/** What the engine says ran, and why its capitals and punctuation failed or took two tries. */
type Ran = { readonly runtime: string; readonly reason?: string };

const heard = (request: AsrRequest, { runtime, reason }: Ran): AsrResult => ({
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
    runtime,
    adapterClass: "product",
    modelSha256: "x",
    config: reason === undefined ? {} : { readableReason: reason },
  },
  metrics: { audioMs: 1000, computeMs: 12 },
});

/** What the fake engines did, in order: `load:<id>`, `unload:<id>`, `ran:<id>`. */
export type Trail = string[];

/** A fake engine named `id`, whose loads, unloads and requests go on `trail`. */
function fakeEngine(id: string, trail: Trail, ran: Ran): AsrEngine {
  let loaded = false;
  return {
    manifest: { ...NEMOTRON_MANIFEST, id },
    capabilities: NEMOTRON_CAPABILITIES,
    resources: NEMOTRON_RESOURCES,
    state: () => (loaded ? "ready" : "absent"),
    pid: () => undefined,
    load: async () => {
      if (!loaded) trail.push(`load:${id}`);
      loaded = true;
      return { loadMs: 0 };
    },
    unload: async () => {
      if (loaded) trail.push(`unload:${id}`);
      loaded = false;
    },
    transcribe: async (request) => {
      loaded = true;
      trail.push(`ran:${id}`);
      return heard(request, ran);
    },
  };
}

type Logged = { event: string; [field: string]: unknown };

/**
 * A server running `served` (one engine, or several, the first the default),
 * one Mac's link to it (an `own` place, or `place`), what its engines did and
 * logged, its places' store, and how to stop it all.
 */
export async function servePeer(
  served?: ServerEngine | readonly ServerEngine[],
  ran: Ran = { runtime: "dicow-worker 1" },
  place: { readonly plan: QuotaPlan; readonly limitSeconds?: number } = { plan: "own" },
) {
  const state = mkdtempSync(join(tmpdir(), "sondine-compute-"));
  const clients = new ClientStore(state);
  const list = served === undefined ? [] : "id" in served ? [served] : served;
  const trail: Trail = [];
  const logged: Logged[] = [];
  const engines = new Map(list.map(({ id }) => [id, fakeEngine(id, trail, ran)]));
  const sessions = new Sessions({
    engine: engines.values().next().value ?? fakeEngine("nemotron", trail, ran),
    engines,
    known: (id) => clients.has(id),
    log: (event, fields) => logged.push({ event, ...fields }),
    onTranscribed: (id, seconds, engine) => clients.charge(id, seconds, null, engine),
  });
  const server = createComputeServer({
    clients,
    sessions,
    name: "test",
    beta: null,
    pollHoldMs: 50,
    ...(list.length === 0 ? {} : { engines: list }),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { id, token } = clients.add(place.plan === "own" ? "own" : "beta", "mac", place);
  const link: ServerLink = {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    serverKey: clients.key().publicKey.toString("base64url"),
    token,
  };
  const stop = async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await sessions.stop();
    rmSync(state, { recursive: true, force: true });
  };
  return { link, stop, trail, logged, clients, id };
}

export const transcribeOnce = (link: ServerLink, prefer?: string) =>
  createRemoteAsrEngine({
    link,
    locality: "own",
    retryMs: 5,
    patienceMs: 200,
    ...(prefer === undefined ? {} : { prefer: () => prefer }),
  }).transcribe({
    id: "r1",
    samples: Int16Array.from({ length: 16_000 }, (_, index) => (index * 7919) % 30_000),
    sampleRate: 16_000,
    speakers: true,
    timestamps: true,
  });
