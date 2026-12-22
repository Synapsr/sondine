import type { AsrCapabilities, AsrEngine, EngineManifest, EngineResources } from "./contract.ts";
import { speechDiarizer } from "./diarize.ts";
import { createLightEngine, lightManifest } from "./light.ts";
import { DIARIZER_ARTIFACT, LIGHT_ASR_ARTIFACT, PARAKEET_ARTIFACT } from "./models/catalog.ts";
import type { InstalledArtifact } from "./models/store.ts";
import { PARAKEET_MANIFEST } from "./parakeet.ts";
import { SPEECH_CPP_RUNTIME } from "./speech-cpp/runtime.ts";
import { assertNoWorkerProcess } from "./speech-cpp/stale-worker.ts";
import { createSpeechWorkerEngine } from "./speech-cpp/worker-engine.ts";

// The two light final transcriptions (ADR 062): Qwen3-ASR 1.7B in its own
// resident worker on a Mac of 16 GB or more, Parakeet's shared worker on a
// Mac of 8 GB, each after speech.cpp's Sortformer.

export const LIGHT_ASR_MANIFEST: EngineManifest = {
  id: "qwen3-asr-1.7b",
  version: "1",
  runtime: `${SPEECH_CPP_RUNTIME.name} ${SPEECH_CPP_RUNTIME.version}`,
  adapterClass: "product",
  stages: ["asr"],
  artifacts: [{ artifactId: LIGHT_ASR_ARTIFACT.artifactId, version: LIGHT_ASR_ARTIFACT.version }],
};

/** The 30 languages of Qwen3-ASR's model card (its Chinese dialects aside). */
const LIGHT_ASR_LANGUAGES: readonly string[] =
  "zh en yue ar de fr es pt id it ko ru th vi ja tr hi ms nl sv da fi pl cs fil fa el hu mk ro".split(
    " ",
  );

/** Qwen3-ASR writes no times: speech.cpp refuses `timestamps` for it. */
export const LIGHT_ASR_CAPABILITIES: AsrCapabilities = {
  streaming: "none",
  nativeSpeakers: false,
  wordTimestamps: false,
  languages: LIGHT_ASR_LANGUAGES,
  maxRequestSeconds: 10 * 60,
  locality: "device",
};

/**
 * The app's cycle (a load, then requests), every child process summed
 * (2026-12-03, `bench/results/light-transcription-16gb-2026-12-03.md`):
 * 2.41 GB at the peak, Sortformer 0.6 GB and Qwen3-ASR 2.4 GB never both, as
 * Qwen3-ASR's worker stops before each diarization. Never beside the
 * journal's model, on a Mac where the two would not fit (`exclusive`).
 */
export const LIGHT_QWEN3_RESOURCES: EngineResources = {
  peakBytesBase: 2_410_000_000,
  peakBytesPerAudioHour: 0,
  coldLoadMs: 3_000,
  unloadLatencyMs: 1_000,
  computeUnits: ["gpu"],
  exclusive: true,
  // Each request starts Qwen3-ASR again after its diarization: a trace would load it.
  tracesWhenWarm: false,
};

/**
 * Parakeet's worker (2 GB, shared with near-live text, which may keep it
 * loaded) beside Sortformer's 0.6 GB. Never beside the journal's model
 * either: the light engine gives back its hold when the journal loads.
 */
export const LIGHT_PARAKEET_RESOURCES: EngineResources = {
  peakBytesBase: 2_600_000_000,
  peakBytesPerAudioHour: 0,
  coldLoadMs: 1_000,
  unloadLatencyMs: 1_000,
  computeUnits: ["gpu"],
  exclusive: true,
};

function checkArtifact(artifact: InstalledArtifact, expected: typeof DIARIZER_ARTIFACT): void {
  if (
    artifact.artifactId !== expected.artifactId ||
    artifact.version !== expected.version ||
    artifact.sha256 !== expected.sha256
  ) {
    throw new Error(
      `${artifact.artifactId}@${artifact.version} is not ${expected.artifactId}@${expected.version}`,
    );
  }
}

export interface LightQwen3Options {
  readonly speechBinary: string;
  readonly text: InstalledArtifact;
  readonly diarizer: InstalledArtifact;
}

/** Qwen3-ASR 1.7B after Sortformer: a Mac of 16 GB or more, under 32 GB. */
export function createLightQwen3Engine(options: LightQwen3Options): AsrEngine {
  const { speechBinary, text, diarizer } = options;
  checkArtifact(text, LIGHT_ASR_ARTIFACT);
  checkArtifact(diarizer, DIARIZER_ARTIFACT);
  const worker = createSpeechWorkerEngine({
    manifest: LIGHT_ASR_MANIFEST,
    capabilities: LIGHT_ASR_CAPABILITIES,
    resources: LIGHT_QWEN3_RESOURCES,
    executable: speechBinary,
    weights: text.path,
    modelSha256: text.sha256,
    runtimeVersion: SPEECH_CPP_RUNTIME.version,
    device: "gpu",
    threads: 4,
    beforeSpawn: () => assertNoWorkerProcess(speechBinary, text.path),
  });
  return createLightEngine({
    manifest: lightManifest(LIGHT_ASR_MANIFEST),
    text: worker,
    diarize: speechDiarizer(speechBinary, diarizer),
    diarizerSha256: diarizer.sha256,
    dedicated: true,
    textSha256: text.sha256,
    resources: LIGHT_QWEN3_RESOURCES,
  });
}

export interface LightParakeetOptions {
  readonly speechBinary: string;
  /** A handle on Parakeet's shared worker (`shareEngine`): a second one never starts. */
  readonly parakeet: AsrEngine;
  readonly parakeetSha256: string;
  readonly diarizer: InstalledArtifact;
}

/** Parakeet after Sortformer: a Mac under 16 GB, where Parakeet is already there. */
export function createLightParakeetEngine(options: LightParakeetOptions): AsrEngine {
  checkArtifact(options.diarizer, DIARIZER_ARTIFACT);
  if (options.parakeetSha256 !== PARAKEET_ARTIFACT.sha256) {
    throw new Error(`Parakeet's weights are not ${PARAKEET_ARTIFACT.artifactId}`);
  }
  return createLightEngine({
    manifest: lightManifest(PARAKEET_MANIFEST),
    text: options.parakeet,
    diarize: speechDiarizer(options.speechBinary, options.diarizer),
    diarizerSha256: options.diarizer.sha256,
    dedicated: false,
    textSha256: options.parakeetSha256,
    resources: LIGHT_PARAKEET_RESOURCES,
  });
}

/** Below this, the light transcription writes with Parakeet; from it, with Qwen3-ASR. */
export const LIGHT_QWEN3_MIN_MEMORY_BYTES = LIGHT_ASR_ARTIFACT.minimumMemoryBytes;

/** Which light transcription a Mac of `memoryBytes` uses (ADR 062). */
export const lightTextFor = (memoryBytes: number): "qwen3" | "parakeet" =>
  // 16 GB Macs report a little under 16 GiB of `totalmem()`: a margin of 1 GiB.
  memoryBytes >= LIGHT_QWEN3_MIN_MEMORY_BYTES - 1024 ** 3 ? "qwen3" : "parakeet";

/** The models the light transcription asks for on a Mac of `memoryBytes`. */
export const lightArtifactsFor = (memoryBytes: number) =>
  lightTextFor(memoryBytes) === "qwen3"
    ? [LIGHT_ASR_ARTIFACT, DIARIZER_ARTIFACT]
    : [PARAKEET_ARTIFACT, DIARIZER_ARTIFACT];
