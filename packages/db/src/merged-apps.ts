import type { Database } from "./database";
import { str } from "./rows";

// The helper ids merged into their app (`mergeHelperApps`), kept so that an
// event the old helper left behind (a spool file of `app:com.hnc.Discord.helper`
// read back at the next start) names the app, never brings the helper's row
// back. No import here: `upsertApp` reads it on every app it records.

/** The setting the merge writes once: `{ atMs, merged: [{ from, to }] }`. */
export const MERGED_HELPERS_KEY = "apps.helpersMerged";

/** The suffixes Chromium and Electron give their helper apps' bundle ids, lowercased (as `ProcessResolver.helperSuffixes`). */
export const HELPER_SUFFIXES = [
  ".helper",
  ".helper.renderer",
  ".helper.gpu",
  ".helper.plugin",
  ".helper.alerts",
] as const;

export const hasHelperSuffix = (bundleId: string): boolean => {
  const lowered = bundleId.toLowerCase();
  return HELPER_SUFFIXES.some((suffix) => lowered.endsWith(suffix));
};

/**
 * The app id a bundle id is recorded under: the app a merged helper id went
 * into, else the id itself. Only an id with a helper suffix reads the setting.
 */
export function recordedAppId(db: Database, bundleId: string): string {
  if (!hasHelperSuffix(bundleId)) return bundleId;
  const row = db.statement("SELECT value FROM settings WHERE key = ?").get(MERGED_HELPERS_KEY);
  if (row === undefined) return bundleId;
  try {
    const value: unknown = JSON.parse(str(row, "value"));
    const merged: unknown =
      typeof value === "object" && value !== null ? Reflect.get(value, "merged") : undefined;
    if (!Array.isArray(merged)) return bundleId;
    for (const entry of merged) {
      if (typeof entry !== "object" || entry === null) continue;
      const from: unknown = Reflect.get(entry, "from");
      const to: unknown = Reflect.get(entry, "to");
      if (from === bundleId && typeof to === "string") return to;
    }
  } catch {
    // A setting that does not parse merges nothing.
  }
  return bundleId;
}
