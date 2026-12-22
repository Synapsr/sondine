import type { ModelArtifactStatus, ModelsStatus } from "@sondine/api";
import { describe, expect, it } from "vitest";
import {
  allReady,
  downloadLeft,
  efficientModels,
  engineModelsMissing,
  modelsBusy,
  modelsReady,
  modelsTooBig,
  modelView,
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
  ...patch,
});

const status = (entry: ModelArtifactStatus, patch: Partial<ModelsStatus> = {}): ModelsStatus => ({
  artifacts: [entry],
  freeDiskBytes: 100 * GB,
  memoryBytes: 32 * 1024 ** 3,
  light: [],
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
        light: [],
        dicow: [],
        dicowOptional: [],
      }),
    ).toBe(false);
    expect(modelsBusy(status(artifact({ phase: "verifying" })))).toBe(true);
    expect(modelsBusy(status(artifact({ phase: "found" })))).toBe(false);
  });
});

describe("models the transcript needs", () => {
  it("leaves near-live text's model out of onboarding", () => {
    const ready = artifact({ phase: "ready" });
    const live = artifact({ artifactId: "parakeet-tdt-0.6b-v3-f16", role: "live" });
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
