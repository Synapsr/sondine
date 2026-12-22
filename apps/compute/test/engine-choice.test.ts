import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DICOW_MANIFEST,
  NEMOTRON_ARTIFACT,
  NEMOTRON_MANIFEST,
  READABLE_FAILED,
} from "@sondine/engines";
import { listEngines, readQuota } from "@sondine/engines/remote";
import { afterEach, expect, it } from "vitest";
import { runCli } from "../src/cli.ts";
import { ClientStore } from "../src/clients.ts";
import { DICOW_SERVED, NEMOTRON_SERVED, NEMOTRON_WEIGHT } from "../src/server.ts";
import { servePeer, transcribeOnce } from "./peers.ts";

// A server with both engines (ADR 066): the Mac's choice runs, one engine
// holds the card at a time, and a Mac that does not choose gets the default.

const dicow = DICOW_SERVED;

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

it("counts a second on Nemotron 1.5 of the place's, DiCoW's one, and keeps each engine's audio", async () => {
  const peer = await servePeer([dicow, NEMOTRON_SERVED], undefined, {
    plan: "trial",
    limitSeconds: 60,
  });
  stop = peer.stop;
  expect((await listEngines(peer.link))?.map(({ id, weight }) => [id, weight])).toEqual([
    [DICOW_MANIFEST.id, 1],
    [NEMOTRON_MANIFEST.id, NEMOTRON_WEIGHT],
  ]);
  await transcribeOnce(peer.link, NEMOTRON_MANIFEST.id);
  // What the Mac's gauge reads is what was charged.
  await expect(readQuota(peer.link)).resolves.toMatchObject({ usedSeconds: 1.5 });
  await transcribeOnce(peer.link, DICOW_MANIFEST.id);
  await expect(readQuota(peer.link)).resolves.toMatchObject({ usedSeconds: 2.5 });
  expect(peer.clients.engineSeconds(peer.id)).toEqual({
    [DICOW_MANIFEST.id]: 1,
    [NEMOTRON_MANIFEST.id]: 1,
  });
});

it("refuses a Nemotron request the hours left pay only at DiCoW's weight", async () => {
  const peer = await servePeer([dicow, NEMOTRON_SERVED], undefined, {
    plan: "trial",
    limitSeconds: 1.2,
  });
  stop = peer.stop;
  await expect(transcribeOnce(peer.link, NEMOTRON_MANIFEST.id)).rejects.toMatchObject({
    code: "quota_exhausted",
  });
  await transcribeOnce(peer.link, DICOW_MANIFEST.id);
  expect(peer.trail).toEqual([`ran:${DICOW_MANIFEST.id}`]);
});

it("counts every second as one on a server with one engine, Nemotron's included", async () => {
  const peer = await servePeer(NEMOTRON_SERVED, undefined, { plan: "trial", limitSeconds: 60 });
  stop = peer.stop;
  expect((await listEngines(peer.link))?.map(({ weight }) => weight)).toEqual([1]);
  await transcribeOnce(peer.link);
  await expect(readQuota(peer.link)).resolves.toMatchObject({ usedSeconds: 1 });
  expect(peer.clients.engineSeconds(peer.id)).toEqual({ [NEMOTRON_MANIFEST.id]: 1 });
});

it("keeps an unlimited place unlimited, and counts its engines", async () => {
  const peer = await servePeer([dicow, NEMOTRON_SERVED]);
  stop = peer.stop;
  await transcribeOnce(peer.link, NEMOTRON_MANIFEST.id);
  await expect(readQuota(peer.link)).resolves.toMatchObject({
    period: "unlimited",
    limitSeconds: null,
  });
  expect(peer.clients.engineSeconds(peer.id)).toEqual({ [NEMOTRON_MANIFEST.id]: 1 });
});

it("reads a usage file from before the engines' counts, and counts them from the next request", () => {
  const state = mkdtempSync(join(tmpdir(), "sondine-compute-"));
  try {
    const now = Date.UTC(2026, 11, 22);
    const clients = new ClientStore(state, () => now);
    const { id } = clients.add("beta", "mac", { plan: "cloud" });
    writeFileSync(
      join(state, "usage", `${id}.json`),
      JSON.stringify({ lastUsedAt: now, month: "2026-12", seconds: 3_600 }),
    );
    expect(clients.quota(id)).toMatchObject({ usedSeconds: 3_600 });
    expect(clients.engineSeconds(id)).toEqual({});
    clients.charge(id, 60, null, { id: NEMOTRON_MANIFEST.id, weight: NEMOTRON_WEIGHT });
    expect(clients.quota(id)).toMatchObject({ usedSeconds: 3_690 });
    expect(clients.engineSeconds(id)).toEqual({ [NEMOTRON_MANIFEST.id]: 60 });
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

it("starts each engine's count again with the calendar month", () => {
  const state = mkdtempSync(join(tmpdir(), "sondine-compute-"));
  try {
    let now = Date.UTC(2026, 11, 31, 23);
    const clients = new ClientStore(state, () => now);
    const { id } = clients.add("own", "mac");
    clients.charge(id, 60, null, { id: DICOW_MANIFEST.id, weight: 1 });
    now = Date.UTC(2027, 0, 1, 1);
    expect(clients.engineSeconds(id)).toEqual({});
    clients.charge(id, 30, null, { id: NEMOTRON_MANIFEST.id, weight: NEMOTRON_WEIGHT });
    expect(clients.engineSeconds(id)).toEqual({ [NEMOTRON_MANIFEST.id]: 30 });
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

it("tells the operator each engine's hours of the month, and how many places used it", async () => {
  const state = mkdtempSync(join(tmpdir(), "sondine-compute-"));
  try {
    const clients = new ClientStore(state);
    const nemotron = { id: NEMOTRON_MANIFEST.id, weight: NEMOTRON_WEIGHT };
    for (const [engine, seconds] of [
      [{ id: DICOW_MANIFEST.id, weight: 1 }, 3_600],
      [nemotron, 1_800],
      [nemotron, 3_600],
    ] as const) {
      clients.charge(clients.add("beta", "mac", { plan: "cloud" }).id, seconds, null, engine);
    }
    const lines: string[] = [];
    const code = await runCli(["engines"], {
      env: { SONDINE_COMPUTE_STATE: state },
      out: (line) => lines.push(line),
    });
    expect(code).toBe(0);
    expect(lines[0]).toMatch(/^\d{4}-\d{2}$/u);
    expect(lines.slice(1).toSorted()).toEqual([
      `${DICOW_MANIFEST.id.padEnd(32)}     1.0 h  1 place`,
      `${NEMOTRON_MANIFEST.id.padEnd(32)}     1.5 h  2 places`,
    ]);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

it("charges Nemotron 1.5 and DiCoW 1 whatever came of the capitals and punctuation", async () => {
  // Only DiCoW's worker writes them (cli.ts gives SONDINE_DICOW_READABLE to it
  // alone); the weight comes from the engine chosen, never from the result.
  for (const ran of [
    { runtime: "dicow-worker 1, readable large" },
    { runtime: `dicow-worker 1${READABLE_FAILED}`, reason: "timeout" },
    { runtime: "speech.cpp 0.9.3" },
  ]) {
    const peer = await servePeer([dicow, NEMOTRON_SERVED], ran, {
      plan: "trial",
      limitSeconds: 60,
    });
    stop = peer.stop;
    await transcribeOnce(peer.link, NEMOTRON_MANIFEST.id);
    await expect(readQuota(peer.link)).resolves.toMatchObject({ usedSeconds: 1.5 });
    await transcribeOnce(peer.link, DICOW_MANIFEST.id);
    await expect(readQuota(peer.link)).resolves.toMatchObject({ usedSeconds: 2.5 });
    await peer.stop();
    stop = async () => undefined;
  }
});
