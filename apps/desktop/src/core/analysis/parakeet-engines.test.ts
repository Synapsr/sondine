import {
  PARAKEET_CAPABILITIES,
  PARAKEET_RESOURCES,
  PARAKEET_ULTRA_ARTIFACT,
  PARAKEET_ULTRA_MANIFEST,
  PARAKEET_V3_ARTIFACT,
  PARAKEET_V3_MANIFEST,
  type AsrEngine,
  type AsrRequest,
  type CatalogArtifact,
  type EngineState,
  type InstalledArtifact,
} from "@sondine/engines";
import { describe, expect, it } from "vitest";
import { parakeetEngines, type ParakeetModels } from "./parakeet-engines";

// The change from Parakeet v3 to Ultra (2027-01-01), on fake workers: who
// writes while Ultra is missing, the change without a restart, never two
// workers, and v3's file erased only once its worker has exited.

const installed = (artifact: CatalogArtifact): InstalledArtifact => ({
  artifactId: artifact.artifactId,
  version: artifact.version,
  dir: `/models/${artifact.artifactId}`,
  path: `/models/${artifact.artifactId}/model.gguf`,
  sizeBytes: artifact.sizeBytes,
  sha256: artifact.sha256,
  licenseId: "CC-BY-4.0",
});

/** Shared by the fake workers: what ran, and how many workers are loaded at once. */
function workers() {
  const log: string[] = [];
  let loaded = 0;
  let mostLoaded = 0;
  const make = (file: InstalledArtifact): AsrEngine => {
    let state: EngineState = "absent";
    const name = file.artifactId === PARAKEET_ULTRA_ARTIFACT.artifactId ? "ultra" : "v3";
    const manifest = name === "ultra" ? PARAKEET_ULTRA_MANIFEST : PARAKEET_V3_MANIFEST;
    const load = async () => {
      if (state === "absent") {
        loaded += 1;
        mostLoaded = Math.max(mostLoaded, loaded);
        log.push(`${name} loads`);
      }
      state = "ready";
      return { loadMs: 1 };
    };
    return {
      manifest,
      capabilities: PARAKEET_CAPABILITIES,
      resources: PARAKEET_RESOURCES,
      state: () => state,
      pid: () => undefined,
      load,
      async transcribe(request) {
        await load();
        log.push(`${name} ${request.id}`);
        return {
          requestId: request.id,
          text: "",
          stop: "complete",
          segments: [],
          languages: [],
          provenance: {
            engineId: manifest.id,
            engineVersion: manifest.version,
            runtime: manifest.runtime,
            adapterClass: manifest.adapterClass,
            modelSha256: file.sha256,
            config: {},
          },
          metrics: { audioMs: 0, computeMs: 0 },
        };
      },
      async unload() {
        if (state !== "absent") {
          loaded -= 1;
          log.push(`${name} exits`);
        }
        state = "absent";
      },
    };
  };
  return { log, make, mostLoaded: () => mostLoaded };
}

function fakeModels(start: readonly CatalogArtifact[], log: string[]) {
  const files = new Map(start.map((artifact) => [artifact.artifactId, installed(artifact)]));
  const listeners: (() => void)[] = [];
  const models: ParakeetModels = {
    installed: (artifactId) => files.get(artifactId) ?? null,
    erase: async (artifactId) => {
      files.delete(artifactId);
      log.push(`${artifactId} erased`);
    },
    onInstalled: (listener) => listeners.push(listener),
  };
  const add = (artifact: CatalogArtifact) => {
    files.set(artifact.artifactId, installed(artifact));
    for (const listener of listeners) listener();
  };
  return { models, files, add };
}

const request = (id: string): AsrRequest => ({
  id,
  samples: new Int16Array(16),
  sampleRate: 16_000,
  speakers: false,
  timestamps: true,
});

const quiet = { info: () => undefined, warn: () => undefined };

describe("Parakeet's worker from v3 to Ultra", () => {
  it("keeps v3 writing while Ultra is not there, and offers nothing without a file", () => {
    const fake = workers();
    const none = parakeetEngines({
      models: fakeModels([], fake.log).models,
      create: fake.make,
      log: quiet,
    });
    expect(none.live()).toBeNull();
    const engines = parakeetEngines({
      models: fakeModels([PARAKEET_V3_ARTIFACT], fake.log).models,
      create: fake.make,
      log: quiet,
    });
    expect(engines.live()?.manifest.id).toBe("parakeet-tdt-0.6b-v3");
    // One worker for the three: the same handle each time, never a second engine.
    expect(engines.dictate()).toBe(engines.dictate());
  });

  it("moves to Ultra once it is verified, without a restart, then erases v3", async () => {
    const fake = workers();
    const store = fakeModels([PARAKEET_V3_ARTIFACT], fake.log);
    const engines = parakeetEngines({ models: store.models, create: fake.make, log: quiet });
    const live = engines.live();
    const dictate = engines.dictate();
    if (live === null || dictate === null) throw new Error("no handles");
    await live.transcribe(request("live-1"));
    store.add(PARAKEET_ULTRA_ARTIFACT);
    await engines.settled();
    // The same handles, now on Ultra.
    expect(engines.live()).toBe(live);
    expect(live.manifest.id).toBe("parakeet-ultra");
    await dictate.transcribe(request("dictate-1"));
    expect(fake.log).toEqual([
      "v3 loads",
      "v3 live-1",
      "v3 exits",
      "parakeet-tdt-0.6b-v3-f16 erased",
      "ultra loads",
      "ultra dictate-1",
    ]);
    expect(fake.mostLoaded()).toBe(1);
    expect(store.files.has(PARAKEET_V3_ARTIFACT.artifactId)).toBe(false);
  });

  it("erases v3 at launch when both are there, and runs Ultra alone", async () => {
    const fake = workers();
    const store = fakeModels([PARAKEET_ULTRA_ARTIFACT, PARAKEET_V3_ARTIFACT], fake.log);
    const engines = parakeetEngines({ models: store.models, create: fake.make, log: quiet });
    expect(engines.live()?.manifest.id).toBe("parakeet-ultra");
    // The launch check reports each verified file.
    store.add(PARAKEET_ULTRA_ARTIFACT);
    await engines.settled();
    expect(store.files.has(PARAKEET_V3_ARTIFACT.artifactId)).toBe(false);
    expect(fake.log).toEqual(["parakeet-tdt-0.6b-v3-f16 erased"]);
  });

  it("leaves v3 at work when Ultra never comes, or when erasing fails", async () => {
    const fake = workers();
    const store = fakeModels([PARAKEET_V3_ARTIFACT], fake.log);
    const warned: string[] = [];
    const engines = parakeetEngines({
      models: {
        ...store.models,
        erase: async () => {
          throw Object.assign(new Error("busy"), { code: "EBUSY" });
        },
      },
      create: fake.make,
      log: { info: () => undefined, warn: (event) => warned.push(event) },
    });
    // Another model installed: nothing changes.
    store.add({ ...PARAKEET_V3_ARTIFACT, artifactId: "whisper-large-v3-turbo-q8" });
    await engines.settled();
    expect(engines.live()?.manifest.id).toBe("parakeet-tdt-0.6b-v3");
    store.add(PARAKEET_ULTRA_ARTIFACT);
    await engines.settled();
    expect(warned).toEqual(["parakeet.replace-failed"]);
    expect(engines.live()?.manifest.id).toBe("parakeet-ultra");
  });
});
