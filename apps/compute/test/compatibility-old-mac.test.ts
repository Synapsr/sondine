import {
  DICOW_MANIFEST,
  NEMOTRON_ARTIFACT,
  NEMOTRON_MANIFEST,
  READABLE_FAILED,
} from "@sondine/engines";
import { afterEach, expect, it, vi } from "vitest";
import { DICOW_SERVED, NEMOTRON_SERVED } from "../src/server.ts";
import { DEFAULT_NEEDS } from "../src/room.ts";
import { servePeer, transcribeOnce } from "./peers.ts";
import { ask, gib, serveRoom, watching } from "./room-peers.ts";

// A Mac 0.27 never asks `engines` and names Nemotron's model in its job; its
// schemas are the same strict ones, which this server's answers still fit.
vi.mock("../../../packages/engines/src/remote/client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../packages/engines/src/remote/client.ts")>()),
  listEngines: async () => null,
}));

let stop: () => Promise<void> = async () => undefined;
afterEach(() => stop());

it("a Mac 0.27 gets the server's engine, DiCoW, under Nemotron's names", async () => {
  const peer = await servePeer(DICOW_SERVED);
  stop = peer.stop;
  const result = await transcribeOnce(peer.link);
  expect(result.text).toBe("bonjour");
  expect(result.provenance).toMatchObject({
    engineId: `${NEMOTRON_MANIFEST.id}:own`,
    modelSha256: NEMOTRON_ARTIFACT.sha256,
    runtime: "sondine-compute, dicow-worker 1",
  });
});

it("a Mac 0.27 gets the default, DiCoW, from a server running both", async () => {
  const peer = await servePeer([DICOW_SERVED, NEMOTRON_SERVED]);
  stop = peer.stop;
  await transcribeOnce(peer.link);
  expect(peer.trail).toEqual([`ran:${DICOW_MANIFEST.id}`]);
});

it("a Mac 0.27 takes a text whose marks were written, and one where that failed, which the log says", async () => {
  const dicow = DICOW_SERVED;
  for (const [ran, logged] of [
    [{ runtime: "dicow-worker 1, readable large" }, [{ event: "transcribed" }]],
    [
      { runtime: "dicow-worker 1, readable large", reason: "signal-9" },
      [{ event: "transcribed" }, { event: "readable-retried", reason: "signal-9" }],
    ],
    [
      { runtime: `dicow-worker 1${READABLE_FAILED}`, reason: "timeout" },
      [{ event: "transcribed" }, { event: "readable-failed", reason: "timeout" }],
    ],
  ] as const) {
    const peer = await servePeer(dicow, ran);
    stop = peer.stop;
    const result = await transcribeOnce(peer.link);
    expect(result.text).toBe("bonjour");
    expect(result.provenance.runtime).toBe(`sondine-compute, ${ran.runtime}`);
    // The reason stays on the server.
    expect(JSON.stringify(result)).not.toContain("eason");
    expect(peer.logged).toEqual(logged);
    await peer.stop();
    stop = async () => undefined;
  }
});

it("a Mac 0.27 reads a full card as a busy server, sends no audio, and waits in line once sent", async () => {
  const peer = await serveRoom([DICOW_SERVED, NEMOTRON_SERVED], {
    needs: new Map([[DICOW_MANIFEST.id, DEFAULT_NEEDS.dicow]]),
    reading: gib(0.8, 30),
  });
  stop = peer.stop;
  const refused = watching();
  await expect(ask(peer.mac(), { fetch: refused.fetch })).rejects.toMatchObject({
    code: "server_busy",
  });
  expect(refused.chunks()).toBe(0);
  peer.room.reading = gib(10, 30);
  const sent = watching(() => {
    peer.room.reading = gib(0.8, 30);
    setTimeout(() => (peer.room.reading = gib(10, 30)), 100);
  });
  await expect(ask(peer.mac(), { fetch: sent.fetch })).resolves.toMatchObject({ text: "bonjour" });
  expect(peer.engines.trail).toEqual([`ran:${DICOW_MANIFEST.id}`]);
});

it("charges a Mac 0.27's request on a server running both at DiCoW's weight, 1×", async () => {
  const peer = await servePeer([DICOW_SERVED, NEMOTRON_SERVED], undefined, {
    plan: "trial",
    limitSeconds: 60,
  });
  stop = peer.stop;
  await transcribeOnce(peer.link);
  expect(peer.clients.quota(peer.id)).toMatchObject({ usedSeconds: 1 });
  expect(peer.clients.engineSeconds(peer.id)).toEqual({ [DICOW_MANIFEST.id]: 1 });
});
