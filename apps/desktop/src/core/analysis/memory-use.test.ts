import { describe, expect, it } from "vitest";
import {
  appOf,
  appShares,
  parseProcesses,
  parseTopCompressed,
  parseVmStat,
  readAppCompressed,
  readVmCounts,
  type RunTool,
} from "./memory-use";
import { createSystemSignals } from "./system-signals";

const PAGE = 16_384;

// `vm_stat` on Téo's Mac under warn pressure (2026-11-08).
const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    15433.
Pages active:                                 360033.
Pages inactive:                               357131.
Pages speculative:                               494.
Pages throttled:                                   0.
Pages wired down:                             416030.
Pages purgeable:                                3209.
Pages stored in compressor:                  1632932.
Pages occupied by compressor:                 894569.
`;

const TOP = `Processes: 1020 total, 3 running, 1017 sleeping, 6200 threads
2026/11/08 09:40:00
PID    CMPRS
8633   1203M
2621   484M+
3454   609M-
609    220M
42     0B
91276  12K
`;

// The real `top -l 1 -stats pid,cmprs -n 10000` on Téo's Mac under heavy load
// (2026-12-01), trimmed to a few rows: a single sample has no trend marks, and
// top pads its columns with trailing spaces.
const TOP_THIS_MAC = `Processes: 1745 total, 108 running, 1 stuck, 1636 sleeping, 12760 threads 
2026/12/01 21:28:44
Load Avg: 224.16, 147.38, 99.06 
CPU usage: 60.17% user, 39.82% sys, 0.0% idle 
SharedLibs: 331M resident, 80M data, 84M linkedit.
MemRegions: 3428410 total, 5792M resident, 163M private, 4776M shared.
PhysMem: 31G used (6385M wired, 12G compressor), 399M unused.
VM: 1062T vsize, 57G framework vsize, 51623329(0) swapins, 65857732(0) swapouts.
Networks: packets: 344199097/422G in, 228122910/261G out.
Disks: 454997510/17T read, 163888437/3735G written.

PID    CMPRS
97833  31M  
97691  2464K
97673  16M  
97587  2704K
97586  7184K
97585  7168K
97584  7232K
97574  7248K
80496  3379M
75649  1652M
53542  1298M
0      0B   
347    58M  
285    22M  
1      29M  
`;

const PS = `    1     0 /sbin/launchd
 1299     1 /Applications/Cursor.app/Contents/MacOS/Cursor
 2621  1299 /Applications/Cursor.app/Contents/Frameworks/Cursor Helper (Renderer).app/Contents/MacOS/Cursor Helper (Renderer)
 3802  1299 /Applications/Cursor.app/Contents/Frameworks/Cursor Helper (Plugin).app/Contents/MacOS/Cursor Helper (Plugin)
 8633  3802 /Users/me/.cursor/extensions/native-preview/lib/tsc
 3400     1 /Applications/Ghostty.app/Contents/MacOS/ghostty
 3401  3400 /bin/zsh
 3454  3401 /Users/me/.local/bin/codex
  609     1 /System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer
  700     1 /usr/local/bin/some-daemon
  536     1 /usr/libexec/logd
`;

describe("what holds the memory macOS counts for its pressure", () => {
  it("reads the pages kept uncompressed and the RAM the compressor occupies", () => {
    expect(parseVmStat(VM_STAT)).toEqual({
      uncompressedBytes: (15_433 + 360_033 + 357_131 + 494) * PAGE,
      compressedBytes: 894_569 * PAGE,
    });
    expect(parseVmStat("Mach Virtual Memory Statistics:")).toBeNull();
  });

  it("reads each process's compressed memory, with top's trend marks", () => {
    expect(parseTopCompressed(TOP)).toEqual(
      new Map([
        [8633, 1203 * 1024 ** 2],
        [2621, 484 * 1024 ** 2],
        [3454, 609 * 1024 ** 2],
        [609, 220 * 1024 ** 2],
        [91276, 12 * 1024],
      ]),
    );
  });

  it("puts a process with the app that quitting would stop", () => {
    const processes = parseProcesses(PS);
    expect(processes.get(2621)?.path).toContain("Cursor Helper (Renderer).app");
    // A helper, and a language server the editor started.
    expect(appOf(2621, processes)).toEqual({ name: "Cursor", appPath: "/Applications/Cursor.app" });
    expect(appOf(8633, processes).name).toBe("Cursor");
    // A command started in a terminal.
    expect(appOf(3454, processes).name).toBe("Ghostty");
    expect(appOf(609, processes)).toEqual({ name: "macOS", appPath: null });
    expect(appOf(536, processes).name).toBe("macOS");
    expect(appOf(700, processes)).toEqual({ name: "some-daemon", appPath: null });
    expect(appOf(12_345, processes).name).toBe("?");
  });

  it("shares the compressor's RAM between apps, the most first", () => {
    const shares = appShares(parseTopCompressed(TOP), parseProcesses(PS), 1_000_000_000);
    expect(shares.map((app) => app.name)).toEqual(["Cursor", "Ghostty", "macOS", "?"]);
    const total = shares.reduce((sum, app) => sum + app.bytes, 0);
    expect(Math.abs(total - 1_000_000_000)).toBeLessThan(10);
  });

  it("reads vm_stat, top and ps through the tools it runs, each within its limit", async () => {
    const calls: { file: string; args: readonly string[]; timeout: number }[] = [];
    const outputs: Record<string, string> = {
      "/usr/bin/vm_stat": VM_STAT,
      "/usr/bin/top": TOP_THIS_MAC,
      "/bin/ps": PS,
    };
    const run: RunTool = async (file, args, timeout) => {
      calls.push({ file, args, timeout });
      return outputs[file] ?? null;
    };
    expect(await readVmCounts(run)).toEqual(parseVmStat(VM_STAT));
    const reading = await readAppCompressed(run);
    expect(reading?.compressed).toEqual(
      new Map([
        [97833, 31 * 1024 ** 2],
        [97691, 2464 * 1024],
        [97673, 16 * 1024 ** 2],
        [97587, 2704 * 1024],
        [97586, 7184 * 1024],
        [97585, 7168 * 1024],
        [97584, 7232 * 1024],
        [97574, 7248 * 1024],
        [80496, 3379 * 1024 ** 2],
        [75649, 1652 * 1024 ** 2],
        [53542, 1298 * 1024 ** 2],
        [347, 58 * 1024 ** 2],
        [285, 22 * 1024 ** 2],
        [1, 29 * 1024 ** 2],
      ]),
    );
    expect(reading?.processes).toEqual(parseProcesses(PS));
    expect(calls).toEqual([
      { file: "/usr/bin/vm_stat", args: [], timeout: 2_000 },
      {
        file: "/usr/bin/top",
        args: ["-l", "1", "-stats", "pid,cmprs", "-n", "10000"],
        timeout: 10_000,
      },
      { file: "/bin/ps", args: ["-axo", "pid=,ppid=,comm="], timeout: 2_000 },
    ]);
  });

  it("reads nothing when top or ps gives nothing, as when top outlasts its limit", async () => {
    for (const missing of ["/usr/bin/top", "/bin/ps"]) {
      const run: RunTool = async (file) =>
        file === missing ? null : file === "/usr/bin/top" ? TOP_THIS_MAC : PS;
      expect(await readAppCompressed(run)).toBeNull();
    }
    expect(await readVmCounts(async () => null)).toBeNull();
  });

  it("runs top once for panels that ask together, then keeps it a while", async () => {
    let tops = 0;
    let now = 0;
    const signals = createSystemSignals({
      power: () => ({ onBattery: false, suspended: false, thermalState: "nominal" }),
      queryIdle: () => undefined,
      now: () => now,
      readVm: async () => ({ uncompressedBytes: 10, compressedBytes: 100 }),
      readApps: async () => {
        tops += 1;
        return { compressed: new Map([[1299, 5]]), processes: parseProcesses(PS) };
      },
    });
    const [first] = await Promise.all([signals.memoryUse(), signals.memoryUse()]);
    expect(first?.apps).toEqual([
      { name: "Cursor", appPath: "/Applications/Cursor.app", bytes: 100 },
    ]);
    now = 10_000;
    await signals.memoryUse();
    expect(tops).toBe(1);
    now = 20_000;
    await signals.memoryUse();
    expect(tops).toBe(2);
  });
});
