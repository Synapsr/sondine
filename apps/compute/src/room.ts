import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";

// Whether an engine fits on the card and in the machine's memory before the
// server takes a request for it, or loads it (ADR 066, « Waiting for room »).
// The card is shared: nothing is set aside, a request waits for room instead.

/** What the server last read; a field it could not read is null, and not checked. */
export interface RoomReading {
  /** Free memory on the card the engines use, in bytes. */
  readonly cardFreeBytes: number | null;
  /** Memory this server may still take: the machine's, within its container's limit. */
  readonly memoryFreeBytes: number | null;
}

/** The room an engine takes once loaded, with a margin. */
export interface EngineNeed {
  readonly cardBytes: number;
  readonly memoryBytes: number;
}

const GIB = 1024 ** 3;

/**
 * From the measures (ADR 066), with about half a gigabyte more: DiCoW peaks at
 * 3.93 GB of the card; Nemotron asks speech.cpp for 3.5 GiB of it beside its
 * experts (2026-12-22, about 3.7 GB) and holds about 14.5 GB of memory
 * (2026-12-11). DiCoW's memory was not measured on its own: half of the 8 GB
 * its container runs in.
 */
export const DEFAULT_NEEDS = {
  dicow: { cardBytes: 4.5 * GIB, memoryBytes: 4 * GIB },
  nemotron: { cardBytes: 4.5 * GIB, memoryBytes: 16 * GIB },
} as const satisfies Record<string, EngineNeed>;

/** How long a request already sent waits for room before the server gives it back (`busy`). */
export const DEFAULT_ROOM_WAIT_MS = 20 * 60_000;

/** `"4.5,16"`: gigabytes of the card, then of memory; null when it is not that. */
export function parseNeed(text: string): EngineNeed | null {
  const parts = text.split(",").map((part) => Number(part.trim()));
  const [card, memory] = parts;
  if (parts.length !== 2 || card === undefined || memory === undefined) return null;
  if (!Number.isFinite(card) || !Number.isFinite(memory) || card < 0 || memory < 0) return null;
  return { cardBytes: card * GIB, memoryBytes: memory * GIB };
}

/**
 * What is short for `need`, given what another engine of this server holds
 * and gives back before this one loads (`freed`); null when it fits, or when
 * nothing could be read.
 */
export function shortOf(
  reading: RoomReading | null,
  need: EngineNeed,
  freed: EngineNeed | null,
): "card" | "memory" | null {
  if (reading === null) return null;
  const { cardFreeBytes, memoryFreeBytes } = reading;
  if (cardFreeBytes !== null && cardFreeBytes + (freed?.cardBytes ?? 0) < need.cardBytes) {
    return "card";
  }
  if (memoryFreeBytes !== null && memoryFreeBytes + (freed?.memoryBytes ?? 0) < need.memoryBytes) {
    return "memory";
  }
  return null;
}

/** `nvidia-smi`'s free memory in MiB, one line per card: the first, the one the engines use. */
export function parseCardFree(output: string): number | null {
  const first = output.trim().split("\n")[0]?.trim() ?? "";
  if (!/^\d+(\.\d+)?$/u.test(first)) return null;
  return Number(first) * 1024 ** 2;
}

/** `MemAvailable` from /proc/meminfo, in bytes: the machine's, seen from a container too. */
export function parseMemAvailable(meminfo: string): number | null {
  const match = /^MemAvailable:\s+(\d+) kB$/mu.exec(meminfo);
  return match?.[1] === undefined ? null : Number(match[1]) * 1024;
}

/**
 * What a cgroup v2 limit leaves, as `docker stats` counts it: the limit less
 * what is used, the inactive file cache aside. Null without a limit.
 */
export function parseCgroupFree(max: string, current: string, stat: string): number | null {
  if (max.trim() === "max") return null;
  const limit = Number(max.trim());
  const used = Number(current.trim());
  const inactive = /^inactive_file (\d+)$/mu.exec(stat)?.[1];
  if (!Number.isFinite(limit) || !Number.isFinite(used)) return null;
  return Math.max(0, limit - (used - Number(inactive ?? 0)));
}

export interface Room {
  /** The last reading; null when the card and the memory could not be read. */
  latest(): RoomReading | null;
  /** Reads again now. */
  refresh(): Promise<RoomReading | null>;
  stop(): void;
}

/** A room that is never read: every engine fits, as before ADR 066's queue. */
export const NO_ROOM: Room = {
  latest: () => null,
  refresh: async () => null,
  stop: () => undefined,
};

const read = (path: string) => readFile(path, "utf8").catch(() => null);

/** `nvidia-smi`'s answer, or null; never its error, which may name a path. */
function nvidiaSmi(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "nvidia-smi",
      ["--query-gpu=memory.free", "--format=csv,noheader,nounits"],
      { timeout: 5_000, windowsHide: true },
      (error, stdout) => resolve(error === null ? stdout : null),
    );
  });
}

/** This machine's room, read every `everyMs` while the server runs. */
export function createRoom(
  options: {
    readonly everyMs?: number;
    readonly cardFree?: () => Promise<string | null>;
    readonly file?: (path: string) => Promise<string | null>;
  } = {},
): Room {
  const cardFree = options.cardFree ?? nvidiaSmi;
  const file = options.file ?? read;
  let latest: RoomReading | null = null;

  async function refresh(): Promise<RoomReading | null> {
    const [smi, meminfo, max, current, stat] = await Promise.all([
      cardFree(),
      file("/proc/meminfo"),
      file("/sys/fs/cgroup/memory.max"),
      file("/sys/fs/cgroup/memory.current"),
      file("/sys/fs/cgroup/memory.stat"),
    ]);
    const card = smi === null ? null : parseCardFree(smi);
    const machine = meminfo === null ? null : parseMemAvailable(meminfo);
    const container =
      max === null || current === null || stat === null
        ? null
        : parseCgroupFree(max, current, stat);
    const memory =
      machine === null ? container : container === null ? machine : Math.min(machine, container);
    latest =
      card === null && memory === null ? null : { cardFreeBytes: card, memoryFreeBytes: memory };
    return latest;
  }

  const timer = setInterval(() => void refresh(), options.everyMs ?? 5_000);
  timer.unref();
  void refresh();
  return {
    latest: () => latest,
    refresh,
    stop: () => clearInterval(timer),
  };
}
