import {
  DICOW_CAPABILITIES,
  DICOW_MANIFEST,
  DICOW_MODEL_SHA256,
  NEMOTRON_MANIFEST,
} from "@sondine/engines";
import { afterEach, describe, expect, it } from "vitest";
import {
  createRoom,
  DEFAULT_NEEDS,
  parseCardFree,
  parseCgroupFree,
  parseMemAvailable,
  parseNeed,
  shortOf,
} from "../src/room.ts";
import { NEMOTRON_SERVED, type ServerEngine } from "../src/server.ts";
import { ask, gib, serveRoom, watching } from "./room-peers.ts";

// Waiting for room (ADR 066): the card is shared and nothing is set aside, so
// an engine that is not loaded runs only once the card and the memory have
// room for it; until then a request is told `busy` before any audio leaves,
// or waits in line once it is sent.

const dicow: ServerEngine = {
  id: DICOW_MANIFEST.id,
  version: DICOW_MANIFEST.version,
  modelSha256: DICOW_MODEL_SHA256,
  maxRequestSeconds: DICOW_CAPABILITIES.maxRequestSeconds,
};
const needs = new Map([
  [DICOW_MANIFEST.id, DEFAULT_NEEDS.dicow],
  [NEMOTRON_MANIFEST.id, DEFAULT_NEEDS.nemotron],
]);

let stop: () => Promise<void> = async () => undefined;
afterEach(() => stop());

describe("the server's room", () => {
  it("tells a Mac busy before any audio leaves when the card has no room", async () => {
    const peer = await serveRoom([dicow], { needs, reading: gib(0.8, 30) });
    stop = peer.stop;
    const watched = watching();
    await expect(ask(peer.mac(), { fetch: watched.fetch })).rejects.toMatchObject({
      code: "server_busy",
    });
    expect(watched.chunks()).toBe(0);
    expect(peer.engines.trail).toEqual([]);
    expect(peer.logged).toContainEqual({
      event: "busy-for-room",
      engine: DICOW_MANIFEST.id,
      short: "card",
    });
  });

  it("asks no more room of an engine already loaded", async () => {
    const peer = await serveRoom([dicow], { needs, reading: gib(10, 30) });
    stop = peer.stop;
    await ask(peer.mac());
    peer.room.reading = gib(0.5, 1);
    await expect(ask(peer.mac())).resolves.toMatchObject({ text: "bonjour" });
    expect(peer.engines.trail).toEqual([`ran:${DICOW_MANIFEST.id}`, `ran:${DICOW_MANIFEST.id}`]);
  });

  it("keeps a request already sent in line while the card is full, and runs it once it frees", async () => {
    const peer = await serveRoom([dicow], { needs, reading: gib(10, 30) });
    stop = peer.stop;
    // The card fills between the opening and the audio.
    const watched = watching(() => {
      peer.room.reading = gib(1, 30);
      setTimeout(() => (peer.room.reading = gib(10, 30)), 150);
    });
    await expect(ask(peer.mac(), { fetch: watched.fetch })).resolves.toMatchObject({
      text: "bonjour",
    });
    expect(peer.logged.filter(({ event }) => event.includes("room"))).toEqual([
      { event: "waiting-for-room", engine: DICOW_MANIFEST.id, short: "card" },
      { event: "room-found", engine: DICOW_MANIFEST.id },
    ]);
  });

  it("keeps a request whose engine failed to load in line, its audio, and runs it again", async () => {
    const peer = await serveRoom([dicow], { needs, reading: gib(10, 30) });
    stop = peer.stop;
    peer.engines.failLoads.set(DICOW_MANIFEST.id, 1);
    await expect(ask(peer.mac())).resolves.toMatchObject({ text: "bonjour" });
    expect(peer.engines.trail).toEqual([`failed:${DICOW_MANIFEST.id}`, `ran:${DICOW_MANIFEST.id}`]);
    // The second run heard the same audio, not a wiped one.
    expect(peer.engines.audio[0]).not.toBe(0);
    expect(peer.logged).toContainEqual({
      event: "waiting-for-room",
      engine: DICOW_MANIFEST.id,
      short: "load",
    });
  });

  it("gives back in time a request whose engine never loads, room or not, and wipes its audio", async () => {
    const peer = await serveRoom([dicow], {
      needs,
      reading: gib(10, 30),
      limits: { roomWaitMs: 300 },
    });
    stop = peer.stop;
    // A broken file, or Python's own error: it fails at every try, with room to spare.
    peer.engines.failLoads.set(DICOW_MANIFEST.id, 1_000);
    await expect(ask(peer.mac())).rejects.toMatchObject({ code: "server_busy" });
    expect(peer.engines.trail.length).toBeGreaterThan(1);
    expect(peer.engines.trail.every((step) => step === `failed:${DICOW_MANIFEST.id}`)).toBe(true);
    expect(peer.logged).toContainEqual({ event: "room-gave-up", engine: DICOW_MANIFEST.id });
    expect(peer.sessions.size).toBe(0);
    for (const audio of peer.engines.handed)
      expect(audio.every((sample) => sample === 0)).toBe(true);
  }, 15_000);

  it("does as before when it cannot read the room: it tries, and forgets a request that did not load", async () => {
    const peer = await serveRoom([dicow], { needs, reading: null });
    stop = peer.stop;
    peer.engines.failLoads.set(DICOW_MANIFEST.id, 1);
    await expect(ask(peer.mac())).rejects.toMatchObject({ code: "server_busy" });
    expect(peer.engines.trail).toEqual([`failed:${DICOW_MANIFEST.id}`]);
    expect(peer.logged.some(({ event }) => event.includes("room"))).toBe(false);
  });

  it("gives a request back as busy once it waited too long", async () => {
    const peer = await serveRoom([dicow], {
      needs,
      reading: gib(10, 30),
      limits: { roomWaitMs: 100 },
    });
    stop = peer.stop;
    const watched = watching(() => (peer.room.reading = gib(1, 30)));
    // The sweep looks every 5 s.
    await expect(ask(peer.mac(), { fetch: watched.fetch })).rejects.toMatchObject({
      code: "server_busy",
    });
    expect(peer.engines.trail).toEqual([]);
    expect(peer.logged).toContainEqual({ event: "room-gave-up", engine: DICOW_MANIFEST.id });
  }, 15_000);

  it("runs a DiCoW request while a Nemotron one waits for memory", async () => {
    const peer = await serveRoom([dicow, NEMOTRON_SERVED], { needs, reading: gib(12, 30) });
    stop = peer.stop;
    // A first DiCoW request holds the engine while the two others arrive.
    const held = Promise.withResolvers<void>();
    peer.engines.gate = held.promise;
    const first = ask(peer.mac(), { prefer: DICOW_MANIFEST.id });
    await expect.poll(() => peer.sessions.size).toBe(1);
    const nemotron = ask(peer.mac(), { prefer: NEMOTRON_MANIFEST.id });
    await expect.poll(() => peer.sessions.size).toBe(2);
    const second = ask(peer.mac(), { prefer: DICOW_MANIFEST.id });
    await expect.poll(() => peer.sessions.size).toBe(3);
    // Then the machine's memory runs short: 8 GB, and DiCoW's 4 would come back.
    peer.room.reading = gib(12, 8);
    peer.engines.gate = null;
    held.resolve();
    await first;
    await second;
    expect(peer.engines.trail).toEqual([`ran:${DICOW_MANIFEST.id}`, `ran:${DICOW_MANIFEST.id}`]);
    expect(peer.logged).toContainEqual({
      event: "waiting-for-room",
      engine: NEMOTRON_MANIFEST.id,
      short: "memory",
    });
    peer.room.reading = gib(12, 30);
    await nemotron;
    expect(peer.engines.trail.at(-1)).toBe(`ran:${NEMOTRON_MANIFEST.id}`);
  });
});

describe("reading the room", () => {
  it("reads the card, the machine and the container, and checks what each engine needs", () => {
    expect(parseCardFree("14826\n2048\n")).toBe(14_826 * 1024 ** 2);
    expect(parseCardFree("[N/A]")).toBeNull();
    expect(parseMemAvailable("MemTotal: 1 kB\nMemAvailable:   14390028 kB\n")).toBe(
      14_390_028 * 1024,
    );
    expect(
      parseCgroupFree(
        "8589934592\n",
        "4339769344\n",
        "anon 1\nactive_file 1871847424\ninactive_file 2384781312\n",
      ),
    ).toBe(8_589_934_592 - (4_339_769_344 - 1_871_847_424 - 2_384_781_312));
    expect(parseCgroupFree("max\n", "1", "")).toBeNull();
    expect(parseNeed("4.5,20")).toEqual(DEFAULT_NEEDS.nemotron);
    expect(parseNeed("4.5")).toBeNull();
    expect(parseNeed("a,b")).toBeNull();
    // What the engine loaded gives back counts.
    expect(shortOf(gib(1, 30), DEFAULT_NEEDS.nemotron, null)).toBe("card");
    expect(shortOf(gib(1, 30), DEFAULT_NEEDS.nemotron, DEFAULT_NEEDS.dicow)).toBeNull();
    expect(shortOf(gib(10, 12), DEFAULT_NEEDS.nemotron, null)).toBe("memory");
    // Weights read twice sit in the active file cache, which the kernel takes back too:
    // 7.5 GiB used of 8, 7 of it cache, and DiCoW still fits.
    const cached = parseCgroupFree(
      String(8 * 1024 ** 3),
      String(7.5 * 1024 ** 3),
      `anon 524288000\nactive_file ${6.5 * 1024 ** 3}\ninactive_file ${0.5 * 1024 ** 3}\n`,
    );
    expect(cached).toBe(7.5 * 1024 ** 3);
    expect(
      shortOf({ cardFreeBytes: null, memoryFreeBytes: cached }, DEFAULT_NEEDS.dicow, null),
    ).toBeNull();
    expect(
      shortOf({ cardFreeBytes: null, memoryFreeBytes: null }, DEFAULT_NEEDS.nemotron, null),
    ).toBeNull();
    expect(shortOf(null, DEFAULT_NEEDS.nemotron, null)).toBeNull();
  });

  it("takes the smaller of the machine's memory and its container's, and nothing it cannot read", async () => {
    const files: Record<string, string> = {
      "/proc/meminfo": "MemAvailable:   16777216 kB\n",
      "/sys/fs/cgroup/memory.max": "8589934592\n",
      "/sys/fs/cgroup/memory.current": "4294967296\n",
      "/sys/fs/cgroup/memory.stat": "inactive_file 0\n",
    };
    const room = createRoom({
      everyMs: 60_000,
      cardFree: async () => "2048\n",
      file: async (path) => files[path] ?? null,
    });
    await expect(room.refresh()).resolves.toEqual(gib(2, 4));
    room.stop();
    const blind = createRoom({
      everyMs: 60_000,
      cardFree: async () => null,
      file: async () => null,
    });
    await expect(blind.refresh()).resolves.toBeNull();
    expect(blind.latest()).toBeNull();
    blind.stop();
  });
});
