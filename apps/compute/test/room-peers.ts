import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EngineError,
  NEMOTRON_CAPABILITIES,
  NEMOTRON_MANIFEST,
  NEMOTRON_RESOURCES,
  type AsrEngine,
  type AsrRequest,
  type AsrResult,
} from "@sondine/engines";
import { createRemoteAsrEngine, type Fetch, type ServerLink } from "@sondine/engines/remote";
import { ClientStore } from "../src/clients.ts";
import type { EngineNeed, Room, RoomReading } from "../src/room.ts";
import { createComputeServer, type ServerEngine } from "../src/server.ts";
import { Sessions, type SessionLimits } from "../src/sessions.ts";

// A server whose card and memory a test sets (ADR 066, « Waiting for room »):
// fake engines, a room read from `room.reading`, and as many Macs as asked.

const GIB = 1024 ** 3;

export const gib = (card: number, memory: number): RoomReading => ({
  cardFreeBytes: card * GIB,
  memoryFreeBytes: memory * GIB,
});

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
    runtime: "test",
    adapterClass: "product",
    modelSha256: "x",
    config: {},
  },
  metrics: { audioMs: 1000, computeMs: 12 },
});

/** What a fake engine does: `ran:<id>`, `failed:<id>`, and the sum of each request's audio. */
export interface Engines {
  readonly trail: string[];
  readonly audio: number[];
  /** The audio each request was handed, as the engine saw it. */
  readonly handed: Int16Array[];
  /** Loads to fail with `load_failed`, by engine id. */
  readonly failLoads: Map<string, number>;
  /** While set, requests on this engine wait for it to resolve. */
  gate: Promise<void> | null;
}

function fakeEngine(id: string, engines: Engines): AsrEngine {
  let loaded = false;
  return {
    manifest: { ...NEMOTRON_MANIFEST, id },
    capabilities: NEMOTRON_CAPABILITIES,
    resources: NEMOTRON_RESOURCES,
    state: () => (loaded ? "ready" : "absent"),
    pid: () => undefined,
    load: async () => {
      loaded = true;
      return { loadMs: 0 };
    },
    unload: async () => {
      loaded = false;
    },
    transcribe: async (request) => {
      engines.handed.push(request.samples);
      const failing = engines.failLoads.get(id) ?? 0;
      if (failing > 0) {
        engines.failLoads.set(id, failing - 1);
        engines.trail.push(`failed:${id}`);
        throw new EngineError("load_failed", "the card is full");
      }
      if (engines.gate !== null) await engines.gate;
      loaded = true;
      engines.trail.push(`ran:${id}`);
      engines.audio.push(request.samples.reduce((sum, sample) => sum + sample, 0));
      return heard(request);
    },
  };
}

type Logged = { event: string; [field: string]: unknown };

export async function serveRoom(
  served: readonly ServerEngine[],
  options: {
    readonly needs: ReadonlyMap<string, EngineNeed>;
    readonly reading: RoomReading | null;
    readonly limits?: Partial<SessionLimits>;
  },
) {
  const state = mkdtempSync(join(tmpdir(), "sondine-compute-"));
  const clients = new ClientStore(state);
  const engines: Engines = { trail: [], audio: [], handed: [], failLoads: new Map(), gate: null };
  const logged: Logged[] = [];
  const room: Room & { reading: RoomReading | null } = {
    reading: options.reading,
    latest: () => room.reading,
    refresh: async () => room.reading,
    stop: () => undefined,
  };
  const fakes = new Map(served.map(({ id }) => [id, fakeEngine(id, engines)]));
  const [first] = fakes.values();
  if (first === undefined) throw new Error("no engine");
  const sessions = new Sessions({
    engine: first,
    engines: fakes,
    known: (id) => clients.has(id),
    log: (event, fields) => logged.push({ event, ...fields }),
    room,
    needs: options.needs,
    limits: { roomCheckMs: 10, loadRetryMs: 20, ...options.limits },
  });
  const server = createComputeServer({
    clients,
    sessions,
    name: "test",
    beta: null,
    pollHoldMs: 50,
    engines: served,
    log: (event, fields) => logged.push({ event, ...fields }),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const serverKey = clients.key().publicKey.toString("base64url");
  /** A new Mac's link. */
  const mac = (): ServerLink => ({ endpoint, serverKey, token: clients.add("own", "mac").token });
  const stop = async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await sessions.stop();
    rmSync(state, { recursive: true, force: true });
  };
  return { mac, stop, room, engines, logged, sessions };
}

/** One request of a second of audio, with `fetch` to watch what leaves. */
export const ask = (link: ServerLink, options: { prefer?: string; fetch?: Fetch } = {}) =>
  createRemoteAsrEngine({
    link,
    locality: "own",
    retryMs: 5,
    patienceMs: 200,
    ...(options.prefer === undefined ? {} : { prefer: () => options.prefer ?? null }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  }).transcribe({
    id: "r1",
    samples: Int16Array.from({ length: 16_000 }, (_, index) => (index * 7919) % 30_000),
    sampleRate: 16_000,
    speakers: true,
    timestamps: true,
  });

/** A fetch that counts the audio's chunks sent, and calls `onChunk` before the first. */
export function watching(onChunk: () => void = () => undefined) {
  let chunks = 0;
  const watched: Fetch = (url, init) => {
    if (init?.method === "PUT" && url.includes("/v1/s/")) {
      if (chunks === 0) onChunk();
      chunks += 1;
    }
    return fetch(url, init);
  };
  return { fetch: watched, chunks: () => chunks };
}
