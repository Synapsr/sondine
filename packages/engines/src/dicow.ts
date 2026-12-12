import { createHash } from "node:crypto";
import type { AsrCapabilities, AsrEngine, EngineManifest, EngineResources } from "./contract.ts";
import { DIARIZER_ARTIFACT } from "./models/catalog.ts";
import type { InstalledArtifact } from "./models/store.ts";
import { SPEECH_CPP_RUNTIME } from "./speech-cpp/runtime.ts";
import {
  createSpeechWorkerEngine,
  type SpeechWorkerDeadlines,
  type SpeechWorkerExit,
} from "./speech-cpp/worker-engine.ts";

// Lightweight target-speaker ASR + diarization engine (ADR 065):
// speech.cpp's Nemotron-3-Diarization 99M (Q8_0) builds 4-channel STNO masks
// (silence, target, non-target, overlap) that guide BUT-FIT/DiCoW_v3_3_large
// (1.6B Whisper-large-v3 with diagonal FDDT layers) over each active speaker.
// Runs in a resident Python/CUDA worker speaking speech.cpp's protocol 3.

export const DICOW_RUNTIME = {
  name: "dicow-worker",
  version: "1",
  workerProtocol: SPEECH_CPP_RUNTIME.workerProtocol,
} as const;

export const DICOW_MODEL = {
  repoId: "BUT-FIT/DiCoW_v3_3_large",
  revision: "e4198692189ff6058eaa1e7b63401911e0d78974",
  license: "CC-BY-4.0",
} as const;

/**
 * Deterministic 64-hex fingerprint of the pinned DiCoW + Nemotron-3-Diarization
 * pair, carried over the compute server wire (wire.ts `modelSha256`) and stored
 * in transcript provenance.
 */
export const DICOW_MODEL_SHA256: string = createHash("sha256")
  .update(`${DICOW_MODEL.repoId}@${DICOW_MODEL.revision}+${DIARIZER_ARTIFACT.sha256}`)
  .digest("hex");

export const DICOW_MANIFEST: EngineManifest = {
  id: "dicow-v3.3-large-nemotron-diar",
  version: "1",
  runtime: `${DICOW_RUNTIME.name} ${DICOW_RUNTIME.version}`,
  adapterClass: "product",
  stages: ["diarize", "asr"],
  artifacts: [{ artifactId: DIARIZER_ARTIFACT.artifactId, version: DIARIZER_ARTIFACT.version }],
};

/** The 99 languages of Whisper large-v3, preserved by DiCoW's acoustic FDDT adapters. */
export const DICOW_LANGUAGES: readonly string[] = (
  "af am ar as az ba be bg bn bo br bs ca cs cy da de el en es et eu fa fi fo fr gl gu haw ha " +
  "he hi hr ht hu hy id is it ja jw ka kk km kn ko la lb ln lo lt lv mg mi mk ml mn mr ms mt " +
  "my ne nl nn no oc pa pl ps pt ro ru sa sd si sk sl sn so sq sr su sv sw ta te tg th tk tl " +
  "tr tt uk ur uz vi yi yo yue zh"
).split(" ");

export const DICOW_CAPABILITIES: AsrCapabilities = {
  streaming: "none",
  nativeSpeakers: true,
  wordTimestamps: true,
  languages: DICOW_LANGUAGES,
  maxRequestSeconds: 55 * 60,
  locality: "device",
};

/**
 * Measured on RTX 5080 (16 GB VRAM, CUDA BF16, SUMM-RE 8 meetings, 2 h 38 min):
 * ~4.0 GB peak VRAM (DiCoW_v3_3_large 3.98 GB + Nemotron-3-Diarization 99M Q8_0
 * run sequentially via `speech diarize`), ~28x real time, zero CPU RAM offload.
 */
export const DICOW_RESOURCES: EngineResources = {
  peakBytesBase: 4_100_000_000,
  peakBytesPerAudioHour: 200_000_000,
  coldLoadMs: 8_000,
  unloadLatencyMs: 2_000,
  computeUnits: ["gpu"],
};

export interface DicowEngineOptions {
  /** Python interpreter (e.g. `python3` or a venv's `bin/python`), or a self-contained worker executable. */
  readonly executable: string;
  /** Arguments placed before `worker`, e.g. `[pathToWorkerPy]`. */
  readonly executableArgs?: readonly string[];
  /** Verified `Nemotron-3-Diarization 99M Q8_0` artifact (`DIARIZER_ARTIFACT`). */
  readonly diarizer: InstalledArtifact;
  /** `speech.cpp` executable used for `speech diarize`. */
  readonly speechBinary: string;
  /** Local Hugging Face cache or directory containing the pinned `DiCoW_v3_3_large` snapshot. */
  readonly dicowModel?: string;
  /** `gpu`, `cpu`, or `auto` (default `gpu`). */
  readonly device?: string;
  readonly threads?: number;
  readonly deadlines?: Partial<SpeechWorkerDeadlines>;
  readonly env?: Readonly<Record<string, string>>;
  readonly onExit?: (exit: SpeechWorkerExit) => void;
}

export function createDicowEngine(options: DicowEngineOptions): AsrEngine {
  const { diarizer } = options;
  if (
    diarizer.artifactId !== DIARIZER_ARTIFACT.artifactId ||
    diarizer.version !== DIARIZER_ARTIFACT.version ||
    diarizer.sha256 !== DIARIZER_ARTIFACT.sha256
  ) {
    throw new Error(
      `${diarizer.artifactId}@${diarizer.version} is not ${DIARIZER_ARTIFACT.artifactId}@${DIARIZER_ARTIFACT.version}`,
    );
  }
  return createSpeechWorkerEngine({
    manifest: DICOW_MANIFEST,
    capabilities: DICOW_CAPABILITIES,
    resources: DICOW_RESOURCES,
    executable: options.executable,
    ...(options.executableArgs === undefined ? {} : { executableArgs: options.executableArgs }),
    weights: diarizer.path,
    modelSha256: DICOW_MODEL_SHA256,
    runtimeVersion: DICOW_RUNTIME.version,
    device: options.device ?? "gpu",
    threads: options.threads ?? 4,
    ...(options.deadlines === undefined ? {} : { deadlines: options.deadlines }),
    ...(options.onExit === undefined ? {} : { onExit: options.onExit }),
    env: {
      SONDINE_DICOW_SPEECH: options.speechBinary,
      SONDINE_DICOW_MODEL: options.dicowModel ?? DICOW_MODEL.repoId,
      SONDINE_DICOW_REVISION: DICOW_MODEL.revision,
      ...options.env,
    },
  });
}
