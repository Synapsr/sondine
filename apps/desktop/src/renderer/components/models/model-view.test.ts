import type { ModelArtifactStatus, ModelsStatus } from "@sondine/api";
import { describe, expect, it } from "vitest";
import {
  allReady,
  downloadLeft,
  efficientModels,
  engineDownloadView,
  engineModelsMissing,
  engineParts,
  modelsBusy,
  modelsReady,
  modelsTooBig,
  modelView,
  offered,
  redoModels,
  standIn,
  unusedNemotron,
} from "./model-view";

const GB = 1_000_000_000;

const artifact = (patch: Partial<ModelArtifactStatus> = {}): ModelArtifactStatus => ({
  artifactId: "nemotron-3.5-transcribe-30b-iq4nl",
  version: "55d2890",
  displayName: "Nemotron",
  sizeBytes: 19 * GB,
  minimumMemoryBytes: 32 * 1024 ** 3,
  role: "final",
  phase: "missing",
  progress: null,
  partialBytes: 0,
  found: null,
  downloadNeedsBytes: 33 * GB,
  problem: null,
  license: { name: "OpenMDW-1.1", url: "https://huggingface.co/org/repo/blob/abc/LICENSE" },
  replacedBy: null,
  ...patch,
});

const status = (entry: ModelArtifactStatus, patch: Partial<ModelsStatus> = {}): ModelsStatus => ({
  artifacts: [entry],
  freeDiskBytes: 100 * GB,
  memoryBytes: 32 * 1024 ** 3,
  dicow: [],
  dicowOptional: [],
  ...patch,
});

describe("model view", () => {
  it("offers the file found on this Mac first, then a file, then a download", () => {
    const found = artifact({
      phase: "found",
      found: { path: "/Users/t/model.gguf", clones: true },
    });
    expect(modelView(status(found), found)).toEqual({
      busy: false,
      ready: false,
      actions: ["import-found", "pick", "download"],
      missingDiskBytes: 0,
      lowMemory: false,
    });
    const missing = artifact();
    expect(modelView(status(missing), missing).actions).toEqual(["download", "pick"]);
  });

  it("offers to resume or discard a stopped download", () => {
    const stopped = artifact({
      phase: "failed",
      partialBytes: 7 * GB,
      problem: { code: "network", message: "reset", atMs: 0 },
    });
    expect(modelView(status(stopped), stopped).actions).toEqual(["resume", "pick", "discard"]);
  });

  it("offers only to cancel a job in progress", () => {
    for (const phase of ["importing", "downloading", "verifying"] as const) {
      const running = artifact({ phase, progress: 0.62 });
      expect(modelView(status(running), running)).toMatchObject({
        busy: true,
        actions: ["cancel"],
      });
    }
  });

  it("says how much disk a download still needs, and when memory is short", () => {
    const missing = artifact();
    expect(
      modelView(status(missing, { freeDiskBytes: 20 * GB, memoryBytes: 16 * 1024 ** 3 }), missing),
    ).toMatchObject({ missingDiskBytes: 13 * GB, lowMemory: true });
  });

  it("knows when every model is ready or one is busy", () => {
    expect(modelsReady(status(artifact({ phase: "ready" })))).toBe(true);
    expect(modelsReady(status(artifact()))).toBe(false);
    expect(
      modelsReady({
        artifacts: [],
        freeDiskBytes: 0,
        memoryBytes: 0,
        dicow: [],
        dicowOptional: [],
      }),
    ).toBe(false);
    expect(modelsBusy(status(artifact({ phase: "verifying" })))).toBe(true);
    expect(modelsBusy(status(artifact({ phase: "found" })))).toBe(false);
  });
});

describe("a model another replaced (Parakeet v3 by Ultra)", () => {
  const ultra = artifact({ artifactId: "parakeet-ultra-f16", role: "live" });
  const v3 = artifact({
    artifactId: "parakeet-tdt-0.6b-v3-f16",
    role: "live",
    phase: "ready",
    replacedBy: "parakeet-ultra-f16",
  });
  const both = { ...status(ultra), artifacts: [ultra, v3] };

  it("is offered to no one", () => {
    expect(both.artifacts.filter(offered).map((entry) => entry.artifactId)).toEqual([
      "parakeet-ultra-f16",
    ]);
  });

  it("is named by its successor while it still writes, and no more once that one is ready", () => {
    expect(standIn(both, ultra)?.artifactId).toBe("parakeet-tdt-0.6b-v3-f16");
    expect(standIn({ ...both, artifacts: [ultra, { ...v3, phase: "missing" }] }, ultra)).toBeNull();
    const ready = { ...ultra, phase: "ready" as const };
    expect(standIn({ ...both, artifacts: [ready, v3] }, ready)).toBeNull();
  });

  it("is offered by « Refaire » under its own name until its successor is ready", () => {
    const cohere = artifact({ artifactId: "cohere", displayName: "Cohere", phase: "ready" });
    const models = [
      { artifactId: "parakeet-ultra-f16", available: true },
      { artifactId: "cohere", available: true },
      { artifactId: "absent", available: true },
    ];
    const v3Only = { ...both, artifacts: [ultra, { ...v3, displayName: "Parakeet v3" }, cohere] };
    expect(redoModels(models, v3Only, "cohere")).toEqual([
      { artifactId: "cohere", displayName: "Cohere" },
      { artifactId: "parakeet-ultra-f16", displayName: "Parakeet v3" },
    ]);
    const installed = { ...ultra, displayName: "Parakeet Ultra", phase: "ready" as const };
    expect(redoModels(models, { ...both, artifacts: [installed, cohere] }, undefined)).toEqual([
      { artifactId: "parakeet-ultra-f16", displayName: "Parakeet Ultra" },
      { artifactId: "cohere", displayName: "Cohere" },
    ]);
    expect(redoModels(models, { ...both, artifacts: [ultra, cohere] }, undefined)).toEqual([
      { artifactId: "cohere", displayName: "Cohere" },
    ]);
  });
});

describe("models the transcript needs", () => {
  it("leaves near-live text's model out of onboarding", () => {
    const ready = artifact({ phase: "ready" });
    const live = artifact({ artifactId: "parakeet-ultra-f16", role: "live" });
    expect(modelsReady({ ...status(ready), artifacts: [ready, live] })).toBe(true);
    expect(modelsReady({ ...status(live), artifacts: [live] })).toBe(false);
    expect(
      modelsBusy({ ...status(ready), artifacts: [ready, { ...live, phase: "downloading" }] }),
    ).toBe(false);
  });
});

describe("a Mac too small for the local model", () => {
  it("says so only while the model it cannot run is not installed", () => {
    const small = { memoryBytes: 16 * 1024 ** 3 };
    expect(modelsTooBig(status(artifact(), small))).toBe(true);
    expect(modelsTooBig(status(artifact()))).toBe(false);
    // Installed anyway (imported by hand): it is not offered again.
    expect(modelsTooBig(status(artifact({ phase: "ready" }), small))).toBe(false);
  });
});

describe("the efficient engine's models (ADR 067)", () => {
  it("are the ones core names for this Mac, and says what is left to download", () => {
    const nemotron = artifact();
    const dicow = artifact({
      artifactId: "dicow-v3.3-large-q8",
      role: "dicow",
      sizeBytes: 1_657_893_107,
      minimumMemoryBytes: 0,
    });
    const diarizer = artifact({
      artifactId: "nemotron-3-diarization-99m-q8",
      role: "dicow",
      sizeBytes: 106_179_488,
      minimumMemoryBytes: 0,
    });
    const named = { dicow: [dicow.artifactId, diarizer.artifactId] };
    const both = { ...status(nemotron, named), artifacts: [nemotron, dicow, diarizer] };
    expect(efficientModels(both)).toEqual([dicow, diarizer]);
    expect(allReady(efficientModels(both))).toBe(false);
    expect(downloadLeft(both, efficientModels(both))).toBe(1_764_072_595);
    // The diarizer installed already: only DiCoW's weights are left.
    const one = { ...both, artifacts: [nemotron, dicow, { ...diarizer, phase: "ready" as const }] };
    expect(downloadLeft(one, efficientModels(one))).toBe(1_657_893_107);
    // Nemotron's by default.
    expect(downloadLeft(both)).toBe(19 * GB);
    expect(allReady([])).toBe(false);
  });
});

describe("the sidebar's « waits for its model » (ADR 067)", () => {
  const dicow = artifact({ artifactId: "dicow-v3.3-large-q8", role: "dicow", phase: "ready" });
  const diarizer = artifact({
    artifactId: "nemotron-3-diarization-99m-q8",
    role: "dicow",
    phase: "ready",
  });
  const punctuation = artifact({
    artifactId: "xlm-roberta-punctuation-truecase-q8",
    role: "dicow",
    phase: "failed",
  });
  const vocabulary = artifact({
    artifactId: "xlm-roberta-punctuation-truecase-vocabulary",
    role: "dicow",
  });
  const named = {
    dicow: [dicow, diarizer, punctuation, vocabulary].map((entry) => entry.artifactId),
    dicowOptional: [punctuation.artifactId, vocabulary.artifactId],
  };
  const on = (...entries: ModelArtifactStatus[]) => ({
    ...status(artifact(), named),
    artifacts: entries,
  });

  it("never says DiCoW is missing when only its capitals and punctuation are", () => {
    const status = on(dicow, diarizer, punctuation, vocabulary);
    expect(engineModelsMissing(status, "dicow")).toBe(false);
    // The models step still offers them: what is left to download counts them.
    expect(downloadLeft(status, efficientModels(status))).toBe(
      punctuation.sizeBytes + vocabulary.sizeBytes,
    );
  });

  it("says it when DiCoW's weights or the diarizer are missing", () => {
    expect(
      engineModelsMissing(
        on({ ...dicow, phase: "missing" }, diarizer, punctuation, vocabulary),
        "dicow",
      ),
    ).toBe(true);
    expect(
      engineModelsMissing(
        on(dicow, { ...diarizer, phase: "downloading" }, punctuation, vocabulary),
        "dicow",
      ),
    ).toBe(true);
    expect(engineModelsMissing(on(), "dicow")).toBe(true);
  });

  it("reads Nemotron's own model on Nemotron", () => {
    expect(engineModelsMissing(on(artifact()), "nemotron")).toBe(true);
    expect(engineModelsMissing(on(artifact({ phase: "ready" })), "nemotron")).toBe(false);
  });
});

describe("the efficient engine as one download (ADR 067)", () => {
  const dicow = artifact({
    artifactId: "dicow",
    sizeBytes: 1.6 * GB,
    downloadNeedsBytes: 1.6 * GB + 14 * GB,
  });
  const diarizer = artifact({
    artifactId: "diarizer",
    sizeBytes: 0.1 * GB,
    downloadNeedsBytes: 0.1 * GB + 14 * GB,
  });
  const punctuation = artifact({
    artifactId: "punctuation",
    sizeBytes: 0.3 * GB,
    downloadNeedsBytes: 0.3 * GB + 14 * GB,
  });
  const of = (...models: ModelArtifactStatus[]) => ({
    ...status(models[0] ?? dicow),
    artifacts: models,
  });
  const view = (...models: ModelArtifactStatus[]) =>
    engineDownloadView(of(...models), models, ["punctuation"]);

  it("downloads every missing file with one button, one margin for the recording", () => {
    const missing = view(dicow, diarizer, punctuation);
    expect(missing).toMatchObject({
      sizeBytes: 2 * GB,
      leftBytes: 2 * GB,
      doneBytes: 0,
      busy: false,
      ready: false,
      resumes: false,
      missingDiskBytes: 0,
      toDownload: ["dicow", "diarizer", "punctuation"],
      running: [],
    });
    const small = engineDownloadView(
      { ...of(dicow, diarizer, punctuation), freeDiskBytes: 10 * GB },
      [dicow, diarizer, punctuation],
    );
    expect(small.missingDiskBytes).toBeCloseTo(6 * GB);
  });

  it("shows one progress, and pauses only what runs", () => {
    const running = view(
      artifact({ ...dicow, phase: "downloading", progress: 0.5 }),
      artifact({ ...diarizer, phase: "ready", downloadNeedsBytes: 0 }),
      punctuation,
    );
    expect(running.busy).toBe(true);
    expect(running.doneBytes).toBeCloseTo(0.9 * GB);
    expect(running.running).toEqual(["dicow"]);
    expect(running.toDownload).toEqual(["punctuation"]);
  });

  it("resumes with what is left, the kept bytes left out", () => {
    const paused = view(
      artifact({ ...dicow, partialBytes: 1 * GB, downloadNeedsBytes: 0.6 * GB + 14 * GB }),
      diarizer,
      punctuation,
    );
    expect(paused.resumes).toBe(true);
    expect(paused.leftBytes).toBeCloseTo(1 * GB);
    expect(paused.doneBytes).toBeCloseTo(1 * GB);
  });

  it("is ready when only the capitals and punctuation failed, and keeps the rest to resume", () => {
    const failed = view(
      artifact({ ...dicow, phase: "ready", downloadNeedsBytes: 0 }),
      artifact({ ...diarizer, phase: "ready", downloadNeedsBytes: 0 }),
      artifact({
        ...punctuation,
        phase: "failed",
        partialBytes: 0.1 * GB,
        problem: { code: "network", message: "reset", atMs: 0 },
      }),
    );
    expect(failed).toMatchObject({
      ready: true,
      complete: false,
      resumes: true,
      problems: ["network"],
      toDownload: ["punctuation"],
    });
    expect(failed.leftBytes).toBeCloseTo(0.2 * GB);
  });

  it("is not ready while a file it needs failed", () => {
    const failed = view(
      artifact({ ...dicow, phase: "failed", problem: { code: "disk_full", message: "", atMs: 0 } }),
      artifact({ ...diarizer, phase: "ready", downloadNeedsBytes: 0 }),
      artifact({ ...punctuation, phase: "ready", downloadNeedsBytes: 0 }),
    );
    expect(failed).toMatchObject({ ready: false, complete: false, problems: ["disk_full"] });
  });
});

describe("the efficient engine's parts, by what each does (ADR 067)", () => {
  const weights = artifact({
    artifactId: "dicow-v3.3-large-q8",
    displayName: "DiCoW v3.3 large (Q8_0)",
    role: "dicow",
    sizeBytes: 1_657_893_107,
    phase: "ready",
    license: { name: "CC-BY-4.0", url: "https://example.invalid/dicow" },
  });
  const diarizer = artifact({
    artifactId: "nemotron-3-diarization-99m-q8",
    displayName: "Nemotron 3 Diarization 99M (Q8_0)",
    role: "dicow",
    sizeBytes: 106_179_488,
    phase: "downloading",
    progress: 0.25,
  });
  const punctuation = artifact({
    artifactId: "xlm-roberta-punctuation-truecase-q8",
    displayName: "XLM-RoBERTa Punctuation Truecase (int8)",
    role: "dicow",
    sizeBytes: 278_908_644,
    partialBytes: 100_000_000,
    license: { name: "Apache-2.0", url: "https://example.invalid/xlm" },
  });
  const vocabulary = artifact({
    artifactId: "xlm-roberta-punctuation-truecase-vocabulary",
    displayName: "XLM-RoBERTa Punctuation Truecase (sp.model)",
    role: "dicow",
    sizeBytes: 5_069_059,
    phase: "ready",
    license: { name: "Apache-2.0", url: "https://example.invalid/xlm" },
  });
  // The catalog's order differs from core's: the parts follow core's.
  const on = {
    ...status(weights),
    artifacts: [punctuation, vocabulary, diarizer, weights],
    dicow: [weights, diarizer, punctuation, vocabulary].map((a) => a.artifactId),
    dicowOptional: [punctuation.artifactId, vocabulary.artifactId],
  };

  it("makes three parts, the two punctuation files one, named without their format", () => {
    const parts = engineParts(on);
    expect(parts.map((part) => [part.role, part.name, part.sizeBytes, part.ready])).toEqual([
      ["writes", "DiCoW v3.3 large", 1_657_893_107, true],
      ["voices", "Nemotron 3 Diarization 99M", 106_179_488, false],
      ["readable", "XLM-RoBERTa Punctuation Truecase", 283_977_703, false],
    ]);
    expect(parts[1]?.done).toBeCloseTo(0.25);
    // The kept bytes and the installed vocabulary count: one state for both files.
    expect(parts[2]?.done).toBeCloseTo((100_000_000 + 5_069_059) / 283_977_703);
    expect(parts[2]?.license.name).toBe("Apache-2.0");
  });
});

describe("the multilingual engine's model, kept but unused (ADR 067)", () => {
  const ready = artifact({ phase: "ready", downloadNeedsBytes: 0 });
  const diarizer = artifact({ artifactId: "diarizer", role: "dicow", phase: "ready" });
  const journal = artifact({ artifactId: "journal", role: "journal", phase: "ready" });
  const on = (...artifacts: ModelArtifactStatus[]) => ({ ...status(ready), artifacts });

  it("is offered to erase while another engine transcribes", () => {
    for (const compute of [
      { destination: "device", deviceMode: "dicow" },
      { destination: "own", deviceMode: "nemotron" },
      { destination: "beta", deviceMode: "nemotron" },
    ] as const) {
      expect(unusedNemotron(on(ready, diarizer, journal), compute)?.artifactId).toBe(
        ready.artifactId,
      );
    }
  });

  it("never while it is the engine in use, nor when it is not installed", () => {
    const compute = { destination: "device", deviceMode: "nemotron" } as const;
    expect(unusedNemotron(on(ready), compute)).toBeNull();
    const dicow = { destination: "device", deviceMode: "dicow" } as const;
    expect(unusedNemotron(on(artifact(), diarizer, journal), dicow)).toBeNull();
  });
});
