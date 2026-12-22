import { computeSettings, setComputeSettings, type Database } from "@sondine/db";
import { ARTIFACT_LAYOUT, artifactDirectory, NEMOTRON_ARTIFACT } from "@sondine/engines";
import { existsSync } from "node:fs";
import { join } from "node:path";

// DiCoW is the default on every Mac (ADR 067, Téo, 2026-12-21). An install
// from before that never stored a choice transcribed with Nemotron, the
// default until then: it keeps Nemotron only when Nemotron's file is on this
// Mac, installed or partly downloaded, and gets DiCoW otherwise. Run at each
// launch, it acts once: it stores the choice, and a stored choice (this Mac,
// the user's machine or the Cloud) is never changed. A new install, with
// nothing stored yet, keeps DiCoW as its default and stores nothing.

export type DefaultEngineOutcome = "chosen-before" | "new-install" | "nemotron" | "dicow";

export function settleDefaultEngine(
  db: Database,
  modelsDir: string,
  nowMs: number,
): DefaultEngineOutcome {
  const stored = db.statement("SELECT 1 FROM settings WHERE key = 'compute'").get();
  if (stored !== undefined) return "chosen-before";
  const used = db
    .statement(
      `SELECT EXISTS (SELECT 1 FROM settings) OR EXISTS (SELECT 1 FROM track_runs)
         OR EXISTS (SELECT 1 FROM episodes) AS used`,
    )
    .get();
  if (used?.["used"] !== 1) return "new-install";
  const dir = artifactDirectory(modelsDir, NEMOTRON_ARTIFACT);
  const nemotronHere =
    existsSync(join(dir, ARTIFACT_LAYOUT.manifest)) ||
    existsSync(join(dir, ARTIFACT_LAYOUT.downloadPartial));
  const deviceMode = nemotronHere ? "nemotron" : "dicow";
  setComputeSettings(db, { ...computeSettings(db), destination: "device", deviceMode }, nowMs);
  return deviceMode;
}
