import {
  DICOW_CAPABILITIES,
  DICOW_MANIFEST,
  DICOW_MODEL_SHA256,
  NEMOTRON_ARTIFACT,
  NEMOTRON_MANIFEST,
} from "@sondine/engines";
import { listEngines } from "@sondine/engines/remote";
import { afterEach, expect, it } from "vitest";
import { NEMOTRON_SERVED, type ServerEngine } from "../src/server.ts";
import { servePeer, transcribeOnce } from "./peers.ts";

// A server with both engines (ADR 066): the Mac's choice runs, one engine
// holds the card at a time, and a Mac that does not choose gets the default.

const dicow: ServerEngine = {
  id: DICOW_MANIFEST.id,
  version: DICOW_MANIFEST.version,
  modelSha256: DICOW_MODEL_SHA256,
  maxRequestSeconds: DICOW_CAPABILITIES.maxRequestSeconds,
};

let stop: () => Promise<void> = async () => undefined;
afterEach(() => stop());

it("lists both, the default first, and runs the one the Mac chose", async () => {
  const peer = await servePeer([dicow, NEMOTRON_SERVED]);
  stop = peer.stop;
  expect((await listEngines(peer.link))?.map(({ id }) => id)).toEqual([
    DICOW_MANIFEST.id,
    NEMOTRON_MANIFEST.id,
  ]);
  const precise = await transcribeOnce(peer.link, NEMOTRON_MANIFEST.id);
  expect(precise.provenance).toMatchObject({
    engineId: `${NEMOTRON_MANIFEST.id}:own`,
    modelSha256: NEMOTRON_ARTIFACT.sha256,
  });
  const fast = await transcribeOnce(peer.link, DICOW_MANIFEST.id);
  expect(fast.provenance).toMatchObject({ engineId: `${DICOW_MANIFEST.id}:own` });
  // One engine on the card at a time: the other leaves before this one loads.
  expect(peer.trail).toEqual([
    `ran:${NEMOTRON_MANIFEST.id}`,
    `unload:${NEMOTRON_MANIFEST.id}`,
    `load:${DICOW_MANIFEST.id}`,
    `ran:${DICOW_MANIFEST.id}`,
  ]);
  expect(peer.logged).toContainEqual({
    event: "engine-switched",
    from: NEMOTRON_MANIFEST.id,
    to: DICOW_MANIFEST.id,
    ms: expect.any(Number),
  });
});

it("gives a Mac that does not choose, or names an engine it does not run, the default", async () => {
  const peer = await servePeer([dicow, NEMOTRON_SERVED]);
  stop = peer.stop;
  await transcribeOnce(peer.link);
  await transcribeOnce(peer.link, "an-engine-it-does-not-run");
  expect(peer.trail.filter((step) => step.startsWith("ran:"))).toEqual([
    `ran:${DICOW_MANIFEST.id}`,
    `ran:${DICOW_MANIFEST.id}`,
  ]);
  expect(peer.logged.some(({ event }) => event === "engine-switched")).toBe(false);
});

it("never names its choice to a server with one engine, which would refuse the field", async () => {
  const peer = await servePeer(dicow);
  stop = peer.stop;
  const result = await transcribeOnce(peer.link, NEMOTRON_MANIFEST.id);
  expect(result.provenance).toMatchObject({ engineId: `${DICOW_MANIFEST.id}:own` });
});
