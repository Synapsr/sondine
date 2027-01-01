import type { AsrCapabilities, AsrEngine, EngineManifest, EngineResources } from "./contract.ts";
import {
  PARAKEET_ULTRA_ARTIFACT,
  PARAKEET_V3_ARTIFACT,
  type CatalogArtifact,
} from "./models/catalog.ts";
import type { InstalledArtifact } from "./models/store.ts";
import { SPEECH_CPP_RUNTIME } from "./speech-cpp/runtime.ts";
import { assertNoWorkerProcess } from "./speech-cpp/stale-worker.ts";
import {
  createSpeechWorkerEngine,
  type SpeechWorkerDeadlines,
  type SpeechWorkerExit,
} from "./speech-cpp/worker-engine.ts";
import { withoutUnknownMarks } from "./unknown-mark.ts";

// Near-live text and the dictations (ADR 018, ADR 056, architecture §10):
// Parakeet Ultra, or v3 until Ultra is there, in its own resident speech.cpp
// worker, next to Nemotron's. One speaker at a time and no diarization; the
// final pass replaces what it writes.

const manifestOf = (id: string, artifact: CatalogArtifact): EngineManifest => ({
  id,
  version: "1",
  runtime: `${SPEECH_CPP_RUNTIME.name} ${SPEECH_CPP_RUNTIME.version}`,
  adapterClass: "product",
  stages: ["asr"],
  artifacts: [{ artifactId: artifact.artifactId, version: artifact.version }],
});

/** What runs record since 2027-01-01. */
export const PARAKEET_ULTRA_MANIFEST = manifestOf("parakeet-ultra", PARAKEET_ULTRA_ARTIFACT);

/** What runs recorded before, and still do while v3 writes, until Ultra is there. */
export const PARAKEET_V3_MANIFEST = manifestOf("parakeet-tdt-0.6b-v3", PARAKEET_V3_ARTIFACT);

const MANIFESTS: readonly EngineManifest[] = [PARAKEET_ULTRA_MANIFEST, PARAKEET_V3_MANIFEST];

/** speech.cpp's model table at the pinned release: the 25 European languages, the same for both. */
const PARAKEET_LANGUAGES: readonly string[] =
  "bg cs da de el en es et fi fr hr hu it lt lv mt nl pl pt ro ru sk sl sv uk".split(" ");

export const PARAKEET_CAPABILITIES: AsrCapabilities = {
  streaming: "none",
  nativeSpeakers: false,
  wordTimestamps: true,
  languages: PARAKEET_LANGUAGES,
  maxRequestSeconds: 10 * 60,
  locality: "device",
};

/**
 * On the maintainer's Mac (2026-11-08, v3): loaded in 0.3 s, 7.9 s of French
 * transcribed in 0.26 s; Ultra has the same layers, so the same cost
 * (bench/results/live-voices-2026-12-31.md, part 3: 1.4 GB, the same GPU
 * time). The peak is an estimate until `analysis_runs.metrics` records it.
 * A dictation's final pass starts while the Mac is in use (`in-use`): it is
 * lighter than DiCoW, and one waiting for idle would hold DiCoW's jobs behind
 * it (ADR 016, "Order").
 */
export const PARAKEET_RESOURCES: EngineResources = {
  peakBytesBase: 2_000_000_000,
  peakBytesPerAudioHour: 0,
  coldLoadMs: 1_000,
  unloadLatencyMs: 1_000,
  computeUnits: ["gpu"],
  automaticStart: "in-use",
};

export interface ParakeetEngineOptions {
  /** The `speech` executable (core's `speechBinary`). */
  readonly speechBinary: string;
  /** Ultra's or v3's file, from `verifyArtifact(modelsDir, …)`. */
  readonly artifact: InstalledArtifact;
  readonly deadlines?: Partial<SpeechWorkerDeadlines>;
  readonly onExit?: (exit: SpeechWorkerExit) => void;
}

export function createParakeetEngine(options: ParakeetEngineOptions): AsrEngine {
  const { artifact } = options;
  const manifest = MANIFESTS.find(
    (candidate) =>
      candidate.artifacts[0]?.artifactId === artifact.artifactId &&
      candidate.artifacts[0].version === artifact.version,
  );
  const pinned = [PARAKEET_ULTRA_ARTIFACT, PARAKEET_V3_ARTIFACT].find(
    (candidate) => candidate.artifactId === artifact.artifactId,
  );
  if (manifest === undefined || pinned === undefined || artifact.sha256 !== pinned.sha256) {
    throw new Error(`${artifact.artifactId}@${artifact.version} is not a pinned Parakeet`);
  }
  const engine = createSpeechWorkerEngine({
    manifest,
    capabilities: PARAKEET_CAPABILITIES,
    resources: PARAKEET_RESOURCES,
    executable: options.speechBinary,
    weights: artifact.path,
    modelSha256: artifact.sha256,
    runtimeVersion: SPEECH_CPP_RUNTIME.version,
    device: "gpu",
    // The final pass may run beside it; two threads leave it the CPU.
    threads: 2,
    ...(options.deadlines === undefined ? {} : { deadlines: options.deadlines }),
    ...(options.onExit === undefined ? {} : { onExit: options.onExit }),
    beforeSpawn: () => assertNoWorkerProcess(options.speechBinary, artifact.path),
  });
  // At the engine's door, so live text and the dictations both get it.
  return {
    ...engine,
    transcribe: async (request, transcribeOptions) =>
      withoutUnknownMarks(await engine.transcribe(request, transcribeOptions)),
  };
}
