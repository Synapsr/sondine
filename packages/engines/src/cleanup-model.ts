import type { EngineManifest, EngineResources, TextCapabilities, TextEngine } from "./contract.ts";
import { LLAMA_CPP_RUNTIME } from "./llama-cpp/runtime.ts";
import { createLlamaServerEngine, type LlamaServerExit } from "./llama-cpp/server-engine.ts";
import { CLEANUP_ARTIFACT } from "./models/catalog.ts";
import type { InstalledArtifact } from "./models/store.ts";

// The dictation's cleanup on this Mac (ADR 064): Qwen3.5 4B Q4_K_M in its own
// llama-server, the journal's runtime (`Sondine Text.app`), on a socket of
// its own; started at a dictation's press, let go 5 minutes after the last.

export const CLEANUP_MANIFEST: EngineManifest = {
  id: "qwen3.5-4b-cleanup",
  version: "1",
  runtime: `${LLAMA_CPP_RUNTIME.name} ${LLAMA_CPP_RUNTIME.version}`,
  adapterClass: "product",
  stages: ["textgen"],
  artifacts: [{ artifactId: CLEANUP_ARTIFACT.artifactId, version: CLEANUP_ARTIFACT.version }],
};

export const CLEANUP_CAPABILITIES: TextCapabilities = {
  languages: ["fr", "en"],
  // The instructions (about 400 tokens), a dictation of 1,200 characters at
  // most and its answer: 4,096 leaves room, and the server allocates only that.
  contextTokens: 4_096,
  maxOutputTokens: 1_024,
  schemaConstrained: true,
  locality: "device",
};

/**
 * Measured on Téo's Mac (MacBook Air M5, 32 GB,
 * `bench/results/dictation-cleanup-2026-12-10.md`): 2.9–3.0 GB resident
 * warm (the weights mapped from the file), a load of 1.5–2.5 s from a warm file.
 */
export const CLEANUP_RESOURCES: EngineResources = {
  peakBytesBase: 3_000_000_000,
  peakBytesPerAudioHour: 0,
  coldLoadMs: 2_500,
  unloadLatencyMs: 2_000,
  computeUnits: ["gpu", "cpu"],
};

export interface CleanupEngineOptions {
  /** `llama-server`: core's `textServer.binary`, the journal's. */
  readonly server: string;
  /** Where it listens: beside the journal's socket, never the same. */
  readonly socket: string;
  /** From the model manager's verified install of `CLEANUP_ARTIFACT`. */
  readonly artifact: InstalledArtifact;
  /** Before each start: core's turn between this server and the journal's. */
  readonly beforeSpawn?: () => Promise<void>;
  readonly onExit?: (exit: LlamaServerExit) => void;
}

export function createCleanupEngine(options: CleanupEngineOptions): TextEngine {
  const { artifact } = options;
  if (
    artifact.artifactId !== CLEANUP_ARTIFACT.artifactId ||
    artifact.version !== CLEANUP_ARTIFACT.version ||
    artifact.sha256 !== CLEANUP_ARTIFACT.sha256
  ) {
    throw new Error(
      `${artifact.artifactId}@${artifact.version} is not ${CLEANUP_ARTIFACT.artifactId}@${CLEANUP_ARTIFACT.version}`,
    );
  }
  return createLlamaServerEngine({
    manifest: CLEANUP_MANIFEST,
    capabilities: CLEANUP_CAPABILITIES,
    resources: CLEANUP_RESOURCES,
    executable: options.server,
    weights: artifact.path,
    modelSha256: artifact.sha256,
    socketPath: options.socket,
    ...(options.beforeSpawn === undefined ? {} : { beforeSpawn: options.beforeSpawn }),
    ...(options.onExit === undefined ? {} : { onExit: options.onExit }),
  });
}
