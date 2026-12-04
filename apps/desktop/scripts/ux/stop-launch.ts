// Stops an app a script launched with `detached: true`, and nothing else.
// The launched process then leads a process group of its own; that group is
// stopped only when `ps` confirms it is the launch's, and never when it is
// the script's or its parent's (a stop by the parent's group once ended a
// whole session). Otherwise only the launched process, by its PID.

import { execFileSync } from "node:child_process";

export type StopTarget = { readonly group: number } | { readonly pid: number };

/** What to signal for launched process `pid` in group `group`, `ours` being the groups not to touch. */
export function stopTarget(pid: number, group: number, ours: readonly number[]): StopTarget {
  return group === pid && !ours.includes(group) ? { group } : { pid };
}

/** The process group of `pid`, or null once it is gone. */
function groupOf(pid: number): number | null {
  try {
    const group = Number(
      execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }).trim(),
    );
    return Number.isInteger(group) && group > 0 ? group : null;
  } catch {
    return null;
  }
}

/** Sends SIGTERM to what launch `pid` started (see above); nothing when it is gone. */
export function stopLaunch(pid: number): void {
  const group = groupOf(pid);
  if (group === null) return;
  const ours = [groupOf(process.pid), groupOf(process.ppid)].filter((value) => value !== null);
  const target = stopTarget(pid, group, ours);
  try {
    if ("group" in target) process.kill(-target.group, "SIGTERM");
    else process.kill(target.pid, "SIGTERM");
  } catch {
    // Gone meanwhile.
  }
}
