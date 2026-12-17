import { execFile } from "node:child_process";
import type { DictationFnKey, DictationStatus } from "@sondine/api";

// What macOS does with Fn (ADR 056): System Settings ▸ Keyboard « Press 🌐
// key to » keeps it in `com.apple.HIToolbox` `AppleFnUsageType`. Read through
// `defaults` (cfprefsd), so a change made a moment ago is seen; a few
// milliseconds, only while Fn is a shortcut. Sondine never writes it.

/** `AppleFnUsageType`'s values, as System Settings writes them. */
const ACTIONS: Readonly<Record<string, DictationFnKey>> = {
  "0": "nothing",
  "1": "input-source",
  "2": "emoji",
  "3": "dictation",
};

/** `defaults read`'s answer; null when unknown to this build. */
export function fnKeyOf(output: string): DictationFnKey | null {
  return ACTIONS[output.trim()] ?? null;
}

/** null: never set (macOS's own default) or not readable. */
export function readFnKey(): Promise<DictationFnKey | null> {
  return new Promise((resolve) => {
    execFile(
      "/usr/bin/defaults",
      ["read", "com.apple.HIToolbox", "AppleFnUsageType"],
      { timeout: 2_000, encoding: "utf8" },
      (error, stdout) => resolve(error === null ? fnKeyOf(stdout) : null),
    );
  });
}

/** The status with Fn's action, read now when Fn is among the shortcuts. */
export async function withFnKey(
  status: DictationStatus,
  read: () => Promise<DictationFnKey | null> = readFnKey,
): Promise<DictationStatus> {
  const fn = status.settings.shortcuts.some(
    (shortcut) => shortcut.kind === "key" && shortcut.key === "fn",
  );
  if (!fn) return { ...status, fnKey: null };
  return { ...status, fnKey: await read() };
}
