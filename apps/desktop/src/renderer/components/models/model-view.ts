import type { DeviceMode, ModelArtifactStatus, ModelsStatus } from "@sondine/api";

// What the model section offers for one catalog artifact, in the first run
// and in Settings (ADR 016 "Models"): a file already on this Mac comes first
// (an import, free when it clones), then choosing a file, then a download the
// user starts. A job in progress can be cancelled; a stopped download keeps
// its bytes to resume, or can be discarded.

export type ModelAction = "import-found" | "pick" | "download" | "resume" | "cancel" | "discard";

export interface ModelView {
  /** A job runs: importing, downloading or verifying. */
  readonly busy: boolean;
  readonly ready: boolean;
  /** The first one is the main action. */
  readonly actions: readonly ModelAction[];
  /** Free space still missing for a download; 0 when there is enough. */
  readonly missingDiskBytes: number;
  /** This Mac has less memory than the model asks for. */
  readonly lowMemory: boolean;
}

export function modelView(status: ModelsStatus, artifact: ModelArtifactStatus): ModelView {
  const missingDiskBytes = Math.max(0, artifact.downloadNeedsBytes - status.freeDiskBytes);
  const lowMemory = status.memoryBytes < artifact.minimumMemoryBytes;
  const base = { missingDiskBytes, lowMemory };
  switch (artifact.phase) {
    case "ready":
      return { ...base, busy: false, ready: true, actions: [] };
    case "importing":
    case "downloading":
    case "verifying":
      return { ...base, busy: true, ready: false, actions: ["cancel"] };
    case "missing":
    case "found":
    case "failed":
      return { ...base, busy: false, ready: false, actions: idleActions(artifact) };
  }
}

function idleActions(artifact: ModelArtifactStatus): ModelAction[] {
  if (artifact.partialBytes > 0) return ["resume", "pick", "discard"];
  if (artifact.found !== null) return ["import-found", "pick", "download"];
  return ["download", "pick"];
}

/** The models every transcript needs (near-live text's has its own setting). */
const finalModels = (status: ModelsStatus) =>
  status.artifacts.filter((artifact) => artifact.role === "final");

/** The memory the transcript's models ask for, in whole GB, and this Mac's. */
export function memoryAsked(status: ModelsStatus): {
  readonly needed: number;
  readonly memory: number;
} {
  const gb = (bytes: number) => Math.round(bytes / 1024 ** 3);
  const needed = Math.max(0, ...finalModels(status).map((artifact) => artifact.minimumMemoryBytes));
  return { needed: gb(needed), memory: gb(status.memoryBytes) };
}

/** Whether every model the transcript needs is installed and verified. */
export function modelsReady(status: ModelsStatus): boolean {
  const models = finalModels(status);
  return models.length > 0 && models.every((artifact) => artifact.phase === "ready");
}

/** Whether a job runs on a model the transcript needs (by default, the complete one's). */
export function modelsBusy(
  status: ModelsStatus,
  models: readonly ModelArtifactStatus[] = finalModels(status),
): boolean {
  return models.some(
    (artifact) =>
      artifact.phase === "importing" ||
      artifact.phase === "downloading" ||
      artifact.phase === "verifying",
  );
}

/**
 * This Mac cannot run the transcript's model: too little memory for one it
 * needs that is not installed (ADR 037: the first run then offers to go on
 * without transcription, and the cloud card).
 */
export function modelsTooBig(status: ModelsStatus): boolean {
  return finalModels(status).some(
    (artifact) => artifact.phase !== "ready" && status.memoryBytes < artifact.minimumMemoryBytes,
  );
}

/** The catalog artifacts named `ids`, as core lists an engine's models. */
export const modelsNamed = (status: ModelsStatus, ids: readonly string[]): ModelArtifactStatus[] =>
  status.artifacts.filter((artifact) => ids.includes(artifact.artifactId));

/**
 * DiCoW's models on this Mac, the efficient engine (ADR 067), as core names
 * them: its Q8_0 weights from 16 GB, its Q5_0 ones below, and the diarizer.
 */
export const efficientModels = (status: ModelsStatus): ModelArtifactStatus[] =>
  modelsNamed(status, status.dicow);

/** The models of the light transcription someone picked before DiCoW (ADR 062). */
export const lightModels = (status: ModelsStatus): ModelArtifactStatus[] =>
  modelsNamed(status, status.light);

/** Whether every one of `models` is installed and verified. */
export const allReady = (models: readonly ModelArtifactStatus[]): boolean =>
  models.length > 0 && models.every((artifact) => artifact.phase === "ready");

/** What is left to download of `models` (by default, Nemotron's), in bytes. */
export function downloadLeft(
  status: ModelsStatus,
  models: readonly ModelArtifactStatus[] = finalModels(status),
): number {
  return models
    .filter((artifact) => artifact.phase !== "ready")
    .reduce((sum, artifact) => sum + artifact.sizeBytes, 0);
}

/**
 * Whether this Mac's engine lacks a model it cannot run without, so the
 * sidebar says it waits for its model: Nemotron's, the light transcription's,
 * or DiCoW's but the files it runs without (`dicowOptional`: its capitals and
 * punctuation's, ADR 067), which the models step still offers.
 */
export function engineModelsMissing(status: ModelsStatus, mode: DeviceMode): boolean {
  if (mode === "nemotron") return !modelsReady(status);
  const own =
    mode === "dicow"
      ? efficientModels(status).filter(
          (artifact) => !status.dicowOptional.includes(artifact.artifactId),
        )
      : lightModels(status);
  return !allReady(own);
}
