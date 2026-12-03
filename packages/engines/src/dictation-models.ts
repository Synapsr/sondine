import type { AsrEngine } from "./contract.ts";
import { PARAKEET_ARTIFACT, type CatalogArtifact } from "./models/catalog.ts";
import type { InstalledArtifact } from "./models/store.ts";
import { PARAKEET_CAPABILITIES } from "./parakeet.ts";
import { SPEECH_CPP_RUNTIME } from "./speech-cpp/runtime.ts";
import type { SpeechWorkerDeadlines, SpeechWorkerExit } from "./speech-cpp/worker-engine.ts";
import { TRANSCRIBE_MODELS, createTranscribeEngine } from "./transcribe-cpp/engine.ts";
import { TRANSCRIBE_CPP_RUNTIME } from "./transcribe-cpp/runtime.ts";

// The models Sondine's dictation offers (ADR 056 "The engines"): Parakeet by
// default, on the speech.cpp worker near-live text already shares, and three
// on demand on transcribe.cpp. The dictation code picks one by artifact id
// and gets an AsrEngine; it knows none of them by name.

export type DictationHighlight =
  | "hears-language"
  | "fewest-errors"
  | "writes-while-speaking"
  | "most-languages";

export interface DictationModel {
  readonly artifactId: string;
  readonly label: string;
  readonly sizeBytes: number;
  readonly license: { readonly id: string; readonly url: string };
  readonly runtime: "speech.cpp" | "transcribe.cpp";
  /** The runtime's version, as its worker reports it. */
  readonly runtimeVersion: string;
  /** BCP 47 primary tags the model takes. */
  readonly languages: readonly string[];
  /** It can tell the language itself; otherwise a request without one gets a default (the worker's). */
  readonly detectsLanguage: boolean;
  /**
   * The usual wait between the release and the text, in ms, for a dictation
   * of 5 to 15 s (bench/results/dictation-latency-2026-12-02.md and
   * dictation-hex-2026-12-02.md; Nemotron streams, so only its last words wait).
   */
  readonly waitMs: number;
  /** What it is best at, for Settings to say in a few words. */
  readonly highlight: DictationHighlight;
  readonly artifact: CatalogArtifact;
}

const entry = (
  artifact: CatalogArtifact,
  runtime: DictationModel["runtime"],
  languages: readonly string[],
  detectsLanguage: boolean,
  waitMs: number,
  highlight: DictationHighlight,
): DictationModel => ({
  artifactId: artifact.artifactId,
  label: artifact.label,
  sizeBytes: artifact.sizeBytes,
  license: { id: artifact.license.id, url: artifact.license.url },
  runtime,
  runtimeVersion:
    runtime === "speech.cpp" ? SPEECH_CPP_RUNTIME.version : TRANSCRIBE_CPP_RUNTIME.version,
  languages,
  detectsLanguage,
  waitMs,
  highlight,
  artifact,
});

/**
 * Measured waits, by artifact (see `DictationModel.waitMs`), and what each
 * is best at: Cohere Transcribe has the fewest wrong words on the Open ASR
 * Leaderboard, Nemotron streams, Whisper takes 99 languages.
 */
const TRAITS: Readonly<Record<string, { waitMs: number; highlight: DictationHighlight }>> = {
  [PARAKEET_ARTIFACT.artifactId]: { waitMs: 160, highlight: "hears-language" },
  "cohere-transcribe-03-2026-q8": { waitMs: 400, highlight: "fewest-errors" },
  "nemotron-3.5-asr-streaming-0.6b-q8": { waitMs: 50, highlight: "writes-while-speaking" },
  "whisper-large-v3-turbo-q8": { waitMs: 950, highlight: "most-languages" },
};
const traitsOf = (artifactId: string) =>
  TRAITS[artifactId] ?? { waitMs: 1_000, highlight: "hears-language" as const };

/** The default first, then the on-demand models in the order ADR 056 lists them. */
export const DICTATION_MODELS: readonly DictationModel[] = [
  entry(
    PARAKEET_ARTIFACT,
    "speech.cpp",
    PARAKEET_CAPABILITIES.languages,
    true,
    traitsOf(PARAKEET_ARTIFACT.artifactId).waitMs,
    traitsOf(PARAKEET_ARTIFACT.artifactId).highlight,
  ),
  ...TRANSCRIBE_MODELS.map((model) =>
    entry(
      model.artifact,
      "transcribe.cpp",
      model.capabilities.languages,
      model.detectsLanguage,
      traitsOf(model.artifact.artifactId).waitMs,
      traitsOf(model.artifact.artifactId).highlight,
    ),
  ),
];

export const DEFAULT_DICTATION_MODEL = PARAKEET_ARTIFACT.artifactId;

export interface DictationEngineDeps {
  /**
   * Parakeet's dictation handle on the engine near-live text shares
   * (`shareEngine`): Parakeet never gets a second worker.
   */
  readonly parakeet?: AsrEngine | null;
  /** Sondine Transcribe.app's worker; null when it is not there (a build without it). */
  readonly transcribeBinary?: string | null;
  /** The model as installed and verified (`verifyArtifact`), for a transcribe.cpp model. */
  readonly installed?: InstalledArtifact | null;
  readonly deadlines?: Partial<SpeechWorkerDeadlines>;
  readonly onExit?: (exit: SpeechWorkerExit) => void;
}

/**
 * The engine of the dictation model `artifactId`, or null when it cannot run
 * here: unknown id, no Parakeet handle, no transcribe worker, or the model
 * not installed (or installed at another version).
 */
export function dictationEngineFor(
  artifactId: string,
  deps: DictationEngineDeps,
): AsrEngine | null {
  if (artifactId === PARAKEET_ARTIFACT.artifactId) return deps.parakeet ?? null;
  const model = TRANSCRIBE_MODELS.find((candidate) => candidate.artifact.artifactId === artifactId);
  const { installed, transcribeBinary } = deps;
  if (model === undefined || transcribeBinary == null || installed == null) return null;
  if (
    installed.artifactId !== artifactId ||
    installed.version !== model.artifact.version ||
    installed.sha256 !== model.artifact.sha256
  ) {
    return null;
  }
  return createTranscribeEngine({
    transcribeBinary,
    artifact: installed,
    ...(deps.deadlines === undefined ? {} : { deadlines: deps.deadlines }),
    ...(deps.onExit === undefined ? {} : { onExit: deps.onExit }),
  });
}
