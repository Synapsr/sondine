import type {
  ComputeStatus,
  DeviceMode,
  ModelArtifactStatus,
  ModelProblemCode,
  ModelsStatus,
} from "@sondine/api";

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

/** The artifacts offered: not one another has replaced (Parakeet v3 by Ultra). */
export const offered = (artifact: ModelArtifactStatus): boolean => artifact.replacedBy === null;

/**
 * The installed artifact `artifact` replaces, which still writes while
 * `artifact` is not ready (Parakeet v3 for Ultra); null otherwise.
 */
export function standIn(
  status: ModelsStatus,
  artifact: ModelArtifactStatus,
): ModelArtifactStatus | null {
  if (artifact.phase === "ready") return null;
  return (
    status.artifacts.find(
      (other) => other.replacedBy === artifact.artifactId && other.phase === "ready",
    ) ?? null
  );
}

/**
 * What « Refaire » offers (ADR 056): each available dictation model that can
 * write now, `current` first, asked by its own id. One not downloaded yet
 * that another stands in for is shown under that one's name (Parakeet v3 for
 * Ultra), as the same worker writes with it.
 */
export function redoModels(
  models: readonly { readonly artifactId: string; readonly available: boolean }[],
  status: ModelsStatus,
  current: string | undefined,
): { readonly artifactId: string; readonly displayName: string }[] {
  return models
    .filter((model) => model.available)
    .flatMap((model) => {
      const artifact = status.artifacts.find((entry) => entry.artifactId === model.artifactId);
      const writes =
        artifact === undefined
          ? null
          : artifact.phase === "ready"
            ? artifact
            : standIn(status, artifact);
      return writes === null
        ? []
        : [{ artifactId: model.artifactId, displayName: writes.displayName }];
    })
    .toSorted((a, b) => Number(b.artifactId === current) - Number(a.artifactId === current));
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

/** A job runs on this model: importing, downloading or verifying. */
const isBusy = (artifact: ModelArtifactStatus) =>
  artifact.phase === "importing" ||
  artifact.phase === "downloading" ||
  artifact.phase === "verifying";

/** Whether a job runs on a model the transcript needs (by default, the complete one's). */
export function modelsBusy(
  status: ModelsStatus,
  models: readonly ModelArtifactStatus[] = finalModels(status),
): boolean {
  return models.some(isBusy);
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
 * sidebar says it waits for its model: Nemotron's, or DiCoW's but the files it
 * runs without (`dicowOptional`: its capitals and punctuation's, ADR 067),
 * which the models step still offers.
 */
export function engineModelsMissing(status: ModelsStatus, mode: DeviceMode): boolean {
  if (mode === "nemotron") return !modelsReady(status);
  return !allReady(
    efficientModels(status).filter(
      (artifact) => !status.dicowOptional.includes(artifact.artifactId),
    ),
  );
}

/**
 * An engine's models as one download (ADR 067: « Ce Mac · efficient », one
 * button for every file it lacks, one progress, one pause). `optional` names
 * the files the engine runs without: once the others are ready, it is ready,
 * and the rest can be resumed.
 */
export interface EngineDownloadView {
  /** Every file's size. */
  readonly sizeBytes: number;
  /** What is still to download, the bytes a stopped download kept left out. */
  readonly leftBytes: number;
  /** What is here: installed files, then the kept or downloaded bytes of the others. */
  readonly doneBytes: number;
  /** A job runs on one of the files. */
  readonly busy: boolean;
  /** The engine can transcribe: every file it needs is installed. */
  readonly ready: boolean;
  /** Every file is installed, the optional ones too. */
  readonly complete: boolean;
  /** A stopped download kept bytes: the button resumes. */
  readonly resumes: boolean;
  /** Free space still missing for the rest; 0 when there is enough. */
  readonly missingDiskBytes: number;
  /** What went wrong, once per kind. */
  readonly problems: readonly ModelProblemCode[];
  /** The files the button downloads: not installed, no job running. */
  readonly toDownload: readonly string[];
  /** The files whose job « Pause » stops, keeping their bytes. */
  readonly running: readonly string[];
}

/** What a file still needs downloaded, a stopped download's kept bytes left out. */
const remaining = (artifact: ModelArtifactStatus) =>
  Math.max(0, artifact.sizeBytes - artifact.partialBytes);

export function engineDownloadView(
  status: ModelsStatus,
  models: readonly ModelArtifactStatus[],
  optional: readonly string[] = [],
): EngineDownloadView {
  const missing = models.filter((artifact) => artifact.phase !== "ready");
  const leftBytes = missing.reduce((sum, artifact) => sum + remaining(artifact), 0);
  // One margin for the recording, not one per file: core adds the same to each file's need.
  const headroom = Math.max(
    0,
    ...missing.map((artifact) => artifact.downloadNeedsBytes - remaining(artifact)),
  );
  const done = (artifact: ModelArtifactStatus) => {
    if (artifact.phase === "ready" || artifact.phase === "verifying") return artifact.sizeBytes;
    if (isBusy(artifact) && artifact.progress !== null) {
      return artifact.sizeBytes * artifact.progress;
    }
    return artifact.partialBytes;
  };
  const problems = [
    ...new Set(
      missing.flatMap((artifact) =>
        artifact.phase === "failed" && artifact.problem !== null ? [artifact.problem.code] : [],
      ),
    ),
  ];
  return {
    sizeBytes: models.reduce((sum, artifact) => sum + artifact.sizeBytes, 0),
    leftBytes,
    doneBytes: models.reduce((sum, artifact) => sum + done(artifact), 0),
    busy: models.some(isBusy),
    ready:
      models.length > 0 &&
      models.every(
        (artifact) => artifact.phase === "ready" || optional.includes(artifact.artifactId),
      ),
    complete: allReady(models),
    resumes: missing.some((artifact) => artifact.partialBytes > 0),
    missingDiskBytes:
      missing.length === 0 ? 0 : Math.max(0, leftBytes + headroom - status.freeDiskBytes),
    problems,
    toDownload: missing.filter((artifact) => !isBusy(artifact)).map((a) => a.artifactId),
    running: models.filter(isBusy).map((artifact) => artifact.artifactId),
  };
}

/** What each part of the efficient engine does (ADR 067), as « Détails » names it. */
export type EnginePartRole = "writes" | "voices" | "readable";

export interface EnginePart {
  readonly role: EnginePartRole;
  /** The model's name, without its file's format. */
  readonly name: string;
  readonly artifacts: readonly ModelArtifactStatus[];
  readonly sizeBytes: number;
  /** Every file installed. */
  readonly ready: boolean;
  /** 0 to 1: what is here of it, a stopped download's kept bytes included. */
  readonly done: number;
  readonly license: ModelArtifactStatus["license"];
}

/** « DiCoW v3.3 large (Q8_0) » → « DiCoW v3.3 large ». */
const modelName = (label: string) => label.replace(/\s*\([^)]*\)$/u, "");

/**
 * DiCoW's files by what they do, in core's order (`ModelsStatus.dicow`): its
 * weights write what is said, the diarizer tells who speaks, and the
 * capitals and punctuation's two files (`dicowOptional`) make one part.
 */
export function engineParts(status: ModelsStatus): EnginePart[] {
  const files = status.dicow.flatMap((id) =>
    status.artifacts.filter((artifact) => artifact.artifactId === id),
  );
  const readable = files.filter((artifact) => status.dicowOptional.includes(artifact.artifactId));
  const [weights, diarizer] = files.filter((artifact) => !readable.includes(artifact));
  const groups: [EnginePartRole, readonly ModelArtifactStatus[]][] = [
    ["writes", weights === undefined ? [] : [weights]],
    ["voices", diarizer === undefined ? [] : [diarizer]],
    ["readable", readable],
  ];
  return groups.flatMap(([role, artifacts]) => {
    const [first] = artifacts;
    if (first === undefined) return [];
    const view = engineDownloadView(status, artifacts);
    return [
      {
        role,
        name: modelName(first.displayName),
        artifacts,
        sizeBytes: view.sizeBytes,
        ready: view.complete,
        done: view.sizeBytes === 0 ? 0 : view.doneBytes / view.sizeBytes,
        // The readable files share one license (ADR 067).
        license: first.license,
      },
    ];
  });
}

/**
 * The multilingual engine's model, installed while this Mac does not
 * transcribe with it (ADR 067), which Settings offers to erase; null
 * otherwise. Only the transcript's own model: never the diarizer, a
 * dictation's models or the journal's.
 */
export function unusedNemotron(
  status: ModelsStatus,
  compute: Pick<ComputeStatus, "destination" | "deviceMode">,
): ModelArtifactStatus | null {
  if (compute.destination === "device" && compute.deviceMode === "nemotron") return null;
  return finalModels(status).find((artifact) => artifact.phase === "ready") ?? null;
}
