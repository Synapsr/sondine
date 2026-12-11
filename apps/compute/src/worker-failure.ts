import { readFileSync } from "node:fs";
import type { EngineError, SpeechWorkerExit } from "@sondine/engines";

// How the speech worker failed to load or died, for the operator's log
// (Téo, 2026-12-03: eight `load_failed` left nothing but their code). Only
// fixed words leave: the phase, the exit or signal, the worker's own fatal
// code, a cause from a closed list matched in the worker's stderr, and the
// container's memory. Never its own words, which may hold a path, a name or
// a session's id; never audio or text.

/** Causes a worker's stderr may show, the first that matches naming it. */
const CAUSES: readonly (readonly [cause: string, pattern: RegExp])[] = [
  [
    "memory",
    // Vulkan's own words for a full card: `ErrorOutOfDeviceMemory`, and
    // ggml's « Device memory allocation of size … failed » (2026-12-11).
    /out of memory|failed to allocate|cannot allocate|bad_alloc|\bENOMEM\b|\bOOM\b|OutOf(?:Device|Host)Memory|Device memory allocation/iu,
  ],
  ["cuda", /\bcuda|\bcublas/iu],
  // An error of Vulkan's, not the device banner every Vulkan build writes
  // (`ggml_vulkan: Found 1 Vulkan devices`), which named every failure `vulkan`.
  ["vulkan", /\bVK_ERROR|\bvk::|^[^\n]*vulkan[^\n]*(?:error|fail)/imu],
  ["metal", /\bmetal\b/iu],
  ["gpu-lost", /device ?lost/iu],
  ["model", /failed to load model|error loading model|invalid magic|unknown model architecture/iu],
  ["segfault", /segmentation fault|\bSIGSEGV\b/iu],
  ["abort", /\baborted\b|\babort\(\)|GGML_ASSERT|assertion failed/iu],
];

/** The first known cause the text shows; null when none. */
export function causeOf(text: string): string | null {
  return CAUSES.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

type Fields = Record<string, string | number>;

/**
 * A `load_failed` or `crashed` as log fields: `phase` (`start`, `load`,
 * `request`), `exit` (`exit 134`, `signal SIGKILL`), the worker's `fatal`
 * code, `cause`; null for another code, whose message may quote what the
 * model wrote.
 */
export function workerFailureFields(error: EngineError): Fields | null {
  if (error.code !== "load_failed" && error.code !== "crashed") return null;
  const message = error.message;
  const phase = /before ready/u.test(message)
    ? "load"
    : /during request/u.test(message)
      ? "request"
      : /could not start|cannot start/u.test(message)
        ? "start"
        : null;
  const exit = /\((exit (?:-?\d+|\?)|signal SIG[A-Z0-9]+)\)/u.exec(message)?.[1] ?? null;
  // The code of the worker's `fatal` (speech.cpp's docs/worker.md), an identifier; never its message.
  const fatal =
    /^the worker could not start: ([a-z][a-z0-9_]{0,39})(?=[\s:(]|$)/u.exec(message)?.[1] ?? null;
  const cause = causeOf(message);
  return {
    ...(phase === null ? {} : { phase }),
    ...(exit === null ? {} : { exit }),
    ...(fatal === null ? {} : { fatal }),
    ...(cause === null ? {} : { cause }),
  };
}

/** Reads one file of the server's own cgroup; null when it cannot. */
export type CgroupRead = (name: string) => string | null;

const readCgroup: CgroupRead = (name) => {
  try {
    return readFileSync(`/sys/fs/cgroup/${name}`, "utf8");
  } catch {
    return null;
  }
};

const MIB = 1024 * 1024;

/**
 * The container's memory as cgroup v2 keeps it: its peak and its limit in
 * MiB, and the kernel's kills for lack of it. A worker killed with SIGKILL
 * says that way whether the limit was the cause (2026-12-03: 23 kills, the
 * kernel log out of reach). Nothing outside cgroup v2.
 */
export function cgroupMemoryFields(read: CgroupRead = readCgroup): Fields {
  const mib = (name: string) => {
    const value = read(name)?.trim();
    return value !== undefined && /^\d+$/u.test(value) ? Math.round(Number(value) / MIB) : null;
  };
  const peak = mib("memory.peak");
  const limit = mib("memory.max");
  const kills = /^oom_kill (\d+)$/mu.exec(read("memory.events") ?? "")?.[1];
  return {
    ...(peak === null ? {} : { peakMiB: peak }),
    ...(limit === null ? {} : { limitMiB: limit }),
    ...(kills === undefined ? {} : { oomKills: Number(kills) }),
  };
}

/** A worker that died unasked, as log fields; null for one the engine stopped. */
export function workerExitFields(
  exit: SpeechWorkerExit,
  read: CgroupRead = readCgroup,
): Fields | null {
  if (exit.expected) return null;
  const cause = causeOf(exit.stderrTail);
  return {
    code: exit.code ?? -1,
    signal: exit.signal ?? "",
    during: exit.during,
    ...(cause === null ? {} : { cause }),
    ...(exit.signal === "SIGKILL" ? cgroupMemoryFields(read) : {}),
  };
}
