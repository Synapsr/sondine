import type { AsrCapabilities, AsrEngine, EngineManifest, EngineResources } from "../contract.ts";
import {
  COHERE_TRANSCRIBE_2_ARTIFACT,
  COHERE_TRANSCRIBE_2_NANO_ARTIFACT,
  COHERE_TRANSCRIBE_ARTIFACT,
  NEMOTRON_STREAMING_ARTIFACT,
  WHISPER_TURBO_ARTIFACT,
  type CatalogArtifact,
} from "../models/catalog.ts";
import type { InstalledArtifact } from "../models/store.ts";
import { assertNoWorkerProcess } from "../speech-cpp/stale-worker.ts";
import {
  createSpeechWorkerEngine,
  type SpeechWorkerDeadlines,
  type SpeechWorkerExit,
} from "../speech-cpp/worker-engine.ts";
import { TRANSCRIBE_CPP_RUNTIME } from "./runtime.ts";

// The dictation models on transcribe.cpp (ADR 056 "The engines"): Sondine's
// own worker (native/transcribe-worker) speaks speech.cpp's protocol 3, so
// the speech worker client drives it as it drives speech.cpp. One worker per
// model, started on demand; the dictation code knows none of them by name.

export interface TranscribeModel {
  readonly artifact: CatalogArtifact;
  /** False: a request without a language gets the worker's default (`default_language` in `ready`). */
  readonly detectsLanguage: boolean;
  readonly capabilities: AsrCapabilities;
  readonly resources: EngineResources;
}

const device = (languages: readonly string[], maxRequestSeconds: number): AsrCapabilities => ({
  // Text comes once the audio is all there; pieces between pauses give text
  // while speaking (ADR 056 "Text while speaking").
  streaming: "none",
  nativeSpeakers: false,
  // Whisper times segments only, Cohere 03-2026 nothing; Nemotron and
  // Cohere 2 time words, which the dictation does not ask for. The worker
  // answers `untimed` when a model times no words.
  wordTimestamps: false,
  languages,
  maxRequestSeconds,
  locality: "device",
});

/**
 * The primary tags of Cohere Transcribe's languages, as its `ready` lists
 * them (`model.languages`), the same for 03-2026 and 2. Cohere Transcribe
 * 03-2026 cannot detect the language: a request without one gets the first
 * of the user's preferred languages it takes, else English (the worker's
 * `default_language`). Cohere Transcribe 2 detects it.
 */
const COHERE_LANGUAGES: readonly string[] = "ar de el en es fr it ja ko nl pl pt vi zh".split(" ");

/** The 32 locales of Nemotron 3.5 ASR Streaming, by language; "fr" is sent as fr-FR, "en" as en-US. */
const NEMOTRON_STREAMING_LANGUAGES: readonly string[] =
  "ar bg cs da de en es et fi fr hi hr hu it ja ko nb nl pl pt ro ru sk sv tr uk vi zh".split(" ");

const WHISPER_LANGUAGES: readonly string[] = (
  "af am ar as az ba be bg bn bo br bs ca cs cy da de el en es et eu fa fi fo fr gl gu haw ha " +
  "he hi hr ht hu hy id is it ja jw ka kk km kn ko la lb ln lo lt lv mg mi mk ml mn mr ms mt " +
  "my ne nl nn no oc pa pl ps pt ro ru sa sd si sk sl sn so sq sr su sv sw ta te tg th tk tl " +
  "tr tt uk ur uz vi yi yo yue zh"
).split(" ");

/** A dictation, or its « Refaire », is minutes at most: longer goes to the final pass. */
const DICTATION_MAX_SECONDS = 10 * 60;

/**
 * Measured on Téo's Mac (MacBook Air M5, 32 GB, macOS 27.2.1), `--device gpu
 * --threads 4`, under `nice -n 19`, 2026-12-02 (Cohere Transcribe 2 and 2
 * Nano: 2026-12-08, transcribe.cpp 0.6.0). The weights are mapped from
 * the file and read by the GPU in place: they sit in the page cache, not in
 * the worker's footprint (100 to 240 MB), so the peak counts both. Cold load
 * includes one second of silence through the model (Whisper pads it to 30 s).
 */
export const TRANSCRIBE_MODELS: readonly TranscribeModel[] = [
  {
    artifact: COHERE_TRANSCRIBE_2_ARTIFACT,
    detectsLanguage: true,
    // No input limit of its own: longer audio is cut at quiet points inside.
    capabilities: device(COHERE_LANGUAGES, DICTATION_MAX_SECONDS),
    resources: {
      // 2.35 GB of weights, a 136 MB footprint at its peak (2026-12-08).
      peakBytesBase: 2_500_000_000,
      peakBytesPerAudioHour: 0,
      coldLoadMs: 1_600,
      unloadLatencyMs: 500,
      computeUnits: ["gpu"],
    },
  },
  {
    artifact: NEMOTRON_STREAMING_ARTIFACT,
    detectsLanguage: true,
    capabilities: device(NEMOTRON_STREAMING_LANGUAGES, DICTATION_MAX_SECONDS),
    resources: {
      // 751 MB of weights, a 236 MB footprint at its peak.
      peakBytesBase: 1_000_000_000,
      peakBytesPerAudioHour: 0,
      coldLoadMs: 400,
      unloadLatencyMs: 500,
      computeUnits: ["gpu"],
    },
  },
  {
    artifact: WHISPER_TURBO_ARTIFACT,
    detectsLanguage: true,
    capabilities: device(WHISPER_LANGUAGES, DICTATION_MAX_SECONDS),
    resources: {
      // 886 MB of weights, a 141 MB footprint at its peak.
      peakBytesBase: 1_030_000_000,
      peakBytesPerAudioHour: 0,
      coldLoadMs: 1_600,
      unloadLatencyMs: 500,
      computeUnits: ["gpu"],
    },
  },
  {
    artifact: COHERE_TRANSCRIBE_2_NANO_ARTIFACT,
    detectsLanguage: true,
    capabilities: device(COHERE_LANGUAGES, DICTATION_MAX_SECONDS),
    resources: {
      // 528 MB of weights, a 110 MB footprint at its peak (2026-12-08).
      peakBytesBase: 650_000_000,
      peakBytesPerAudioHour: 0,
      coldLoadMs: 1_100,
      unloadLatencyMs: 500,
      computeUnits: ["gpu"],
    },
  },
  {
    artifact: COHERE_TRANSCRIBE_ARTIFACT,
    detectsLanguage: false,
    // The model's own input limit (`max_audio_ms` in `ready`: 400 s).
    capabilities: device(COHERE_LANGUAGES, 400),
    resources: {
      // 2.41 GB of weights, a 142 MB footprint at its peak.
      peakBytesBase: 2_560_000_000,
      peakBytesPerAudioHour: 0,
      coldLoadMs: 1_500,
      unloadLatencyMs: 500,
      computeUnits: ["gpu"],
    },
  },
];

export const transcribeModel = (artifactId: string): TranscribeModel | undefined =>
  TRANSCRIBE_MODELS.find((model) => model.artifact.artifactId === artifactId);

export function transcribeManifest(artifact: CatalogArtifact): EngineManifest {
  return {
    id: artifact.artifactId,
    version: "1",
    runtime: `${TRANSCRIBE_CPP_RUNTIME.name} ${TRANSCRIBE_CPP_RUNTIME.version}`,
    adapterClass: "product",
    stages: ["asr"],
    artifacts: [{ artifactId: artifact.artifactId, version: artifact.version }],
  };
}

export interface TranscribeEngineOptions {
  /** Sondine Transcribe.app's worker (main's `transcribeExecutable()`). */
  readonly transcribeBinary: string;
  /** From `verifyArtifact(modelsDir, <one of TRANSCRIBE_MODELS>, …)`. */
  readonly artifact: InstalledArtifact;
  readonly deadlines?: Partial<SpeechWorkerDeadlines>;
  readonly onExit?: (exit: SpeechWorkerExit) => void;
  /** Tests: arguments before `worker` (a Node script run by `process.execPath`). */
  readonly executableArgs?: readonly string[];
}

export function createTranscribeEngine(options: TranscribeEngineOptions): AsrEngine {
  const { artifact } = options;
  const model = transcribeModel(artifact.artifactId);
  if (
    model === undefined ||
    artifact.version !== model.artifact.version ||
    artifact.sha256 !== model.artifact.sha256
  ) {
    throw new Error(
      `${artifact.artifactId}@${artifact.version} is not a model of ${TRANSCRIBE_CPP_RUNTIME.name}`,
    );
  }
  return createSpeechWorkerEngine({
    manifest: transcribeManifest(model.artifact),
    capabilities: model.capabilities,
    resources: model.resources,
    executable: options.transcribeBinary,
    ...(options.executableArgs === undefined ? {} : { executableArgs: options.executableArgs }),
    weights: artifact.path,
    modelSha256: artifact.sha256,
    runtimeVersion: TRANSCRIBE_CPP_RUNTIME.version,
    device: "gpu",
    // The models run on Metal; four threads for what stays on the CPU.
    threads: 4,
    ...(options.deadlines === undefined ? {} : { deadlines: options.deadlines }),
    ...(options.onExit === undefined ? {} : { onExit: options.onExit }),
    beforeSpawn: () => assertNoWorkerProcess(options.transcribeBinary, artifact.path),
  });
}
