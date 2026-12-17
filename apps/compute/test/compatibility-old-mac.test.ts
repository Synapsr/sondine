import {
  DICOW_CAPABILITIES,
  DICOW_MANIFEST,
  DICOW_MODEL_SHA256,
  NEMOTRON_ARTIFACT,
  NEMOTRON_MANIFEST,
} from "@sondine/engines";
import { afterEach, expect, it, vi } from "vitest";
import { NEMOTRON_SERVED } from "../src/server.ts";
import { servePeer, transcribeOnce } from "./peers.ts";

// A Mac 0.27 never asks `engines` and names Nemotron's model in its job; its
// schemas are the same strict ones, which this server's answers still fit.
vi.mock("../../../packages/engines/src/remote/client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../packages/engines/src/remote/client.ts")>()),
  listEngines: async () => null,
}));

let stop: () => Promise<void> = async () => undefined;
afterEach(() => stop());

it("a Mac 0.27 gets the server's engine, DiCoW, under Nemotron's names", async () => {
  const peer = await servePeer({
    id: DICOW_MANIFEST.id,
    version: DICOW_MANIFEST.version,
    modelSha256: DICOW_MODEL_SHA256,
    maxRequestSeconds: DICOW_CAPABILITIES.maxRequestSeconds,
  });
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
  const peer = await servePeer([
    {
      id: DICOW_MANIFEST.id,
      version: DICOW_MANIFEST.version,
      modelSha256: DICOW_MODEL_SHA256,
      maxRequestSeconds: DICOW_CAPABILITIES.maxRequestSeconds,
    },
    NEMOTRON_SERVED,
  ]);
  stop = peer.stop;
  await transcribeOnce(peer.link);
  expect(peer.trail).toEqual([`ran:${DICOW_MANIFEST.id}`]);
});
