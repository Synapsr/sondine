import { computeSettings, setComputeSettings } from "@sondine/db";
import { ARTIFACT_LAYOUT, artifactDirectory, NEMOTRON_ARTIFACT } from "@sondine/engines";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempDb, type TempDb } from "../../../test/capture-fixture";
import { settleDefaultEngine } from "./default-engine";

let temp: TempDb;
let models: string;
beforeEach(() => {
  temp = tempDb();
  models = mkdtempSync(join(tmpdir(), "sondine-models-"));
});
afterEach(() => {
  temp.cleanup();
  rmSync(models, { recursive: true, force: true });
});

/** An install from before ADR 067: it was used, and never stored where to transcribe. */
const usedBefore = () =>
  temp.db.client
    .prepare("INSERT INTO settings (key, value, updated_at_ms) VALUES ('live.enabled', 'true', 0)")
    .run();

/** Nemotron's file in the models folder: installed (its manifest) or partly downloaded. */
function nemotron(file: "installed" | "partial") {
  const dir = artifactDirectory(models, NEMOTRON_ARTIFACT);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, file === "installed" ? ARTIFACT_LAYOUT.manifest : ARTIFACT_LAYOUT.downloadPartial),
    "",
  );
}

const own = { endpoint: "https://gpu.local", serverKey: "k", token: "t", name: "GPU" };

describe("the engine an install from before ADR 067 gets, once (Téo, 2026-12-21)", () => {
  it("keeps Nemotron when its file is installed, whatever the Mac's memory", () => {
    usedBefore();
    nemotron("installed");
    expect(settleDefaultEngine(temp.db, models, 1)).toBe("nemotron");
    expect(computeSettings(temp.db)).toMatchObject({
      destination: "device",
      deviceMode: "nemotron",
    });
  });

  it("keeps Nemotron when its download was started: its bytes resume", () => {
    usedBefore();
    nemotron("partial");
    expect(settleDefaultEngine(temp.db, models, 1)).toBe("nemotron");
  });

  it("gives DiCoW when Nemotron's file is not on this Mac, a 16 GB Mac's case and a 32 GB one's alike", () => {
    usedBefore();
    expect(settleDefaultEngine(temp.db, models, 1)).toBe("dicow");
    expect(computeSettings(temp.db)).toMatchObject({ destination: "device", deviceMode: "dicow" });
  });

  it("acts once: the choice it stored is then the user's, as any other", () => {
    usedBefore();
    expect(settleDefaultEngine(temp.db, models, 1)).toBe("dicow");
    nemotron("installed");
    expect(settleDefaultEngine(temp.db, models, 2)).toBe("chosen-before");
    expect(computeSettings(temp.db).deviceMode).toBe("dicow");
  });

  it("never changes a stored choice: this Mac's engine, the user's machine, the Cloud", () => {
    for (const stored of [
      { destination: "device", deviceMode: "nemotron" },
      { destination: "own", deviceMode: "nemotron", own },
      { destination: "beta", deviceMode: "nemotron", beta: own },
    ] as const) {
      temp.cleanup();
      temp = tempDb();
      setComputeSettings(
        temp.db,
        { cloudEngine: "efficient", own: null, beta: null, ...stored },
        0,
      );
      const before = computeSettings(temp.db);
      expect(settleDefaultEngine(temp.db, models, 1)).toBe("chosen-before");
      expect(computeSettings(temp.db)).toEqual(before);
    }
  });

  it("stores nothing for a new install: DiCoW is its default, still to download", () => {
    nemotron("installed");
    expect(settleDefaultEngine(temp.db, models, 1)).toBe("new-install");
    expect(
      temp.db.client.prepare("SELECT count(*) AS n FROM settings WHERE key = 'compute'").get(),
    ).toEqual({ n: 0 });
    expect(computeSettings(temp.db).deviceMode).toBe("dicow");
  });
});
