export {
  automaticStartOf,
  EngineError,
  peakBytesFor,
  takesWords,
  type AutomaticStart,
  type AdapterClass,
  type ArtifactRef,
  type AsrCapabilities,
  type AsrEngine,
  type AsrRequest,
  type AsrResult,
  type AsrSegment,
  type AsrToken,
  type EngineErrorCode,
  type EngineManifest,
  type EngineProvenance,
  type EngineResources,
  type EngineStage,
  type EngineState,
  type GenerateOptions,
  type ResidentEngine,
  type TextCapabilities,
  type TextEngine,
  type TextRequest,
  type TextResult,
  type TranscribeOptions,
} from "./contract.ts";
export { AWAKE_STEP_MS, awakeTimeout, type AwakeTimer } from "./awake-timer.ts";
export {
  DIARIZER_CLOSE_GRACE_MS,
  parseDiarization,
  speechDiarizer,
  waveFile,
  type Diarize,
  type DiarizeOptions,
  type VoiceTurn,
} from "./diarize.ts";
export {
  createLiveDiarizer,
  MAX_PUSH_SAMPLES,
  type Heard,
  type LiveDiarizer,
  type LiveDiarizerDeadlines,
  type LiveDiarizerOptions,
} from "./live-voices/worker.ts";
export { LIVE_RUNTIME } from "./live-voices/runtime.ts";
export {
  createDicowNativeEngine,
  createDicowPass,
  DICOW_NATIVE_CAPABILITIES,
  DICOW_Q5_RESOURCES,
  DICOW_Q8_RESOURCES,
  DICOW_WORD_TIMES,
  dicowArtifactFor,
  dicowArtifactsFor,
  dicowNativeManifest,
  dicowPromptWords,
  dicowTurns,
  type DicowNativeOptions,
  type DicowPassOptions,
  type DicowQuant,
  type DicowTurn,
} from "./dicow-native/engine.ts";
export {
  READABLE_ARTIFACTS,
  READABLE_LANGUAGES,
  READABLE_REASON,
  type ReadableFiles,
  type ReadableOutcome,
  type ReadableReason,
} from "./dicow-native/readable.ts";
export { DICOW_NATIVE_RUNTIME } from "./dicow-native/runtime.ts";
export {
  CLEANUP_ARTIFACT,
  COHERE_TRANSCRIBE_2_ARTIFACT,
  COHERE_TRANSCRIBE_2_NANO_ARTIFACT,
  COHERE_TRANSCRIBE_ARTIFACT,
  DIARIZER_ARTIFACT,
  DICOW_Q5_ARTIFACT,
  DICOW_Q8_ARTIFACT,
  JOURNAL_ARTIFACT,
  MODEL_CATALOG,
  NEMOTRON_ARTIFACT,
  NEMOTRON_STREAMING_ARTIFACT,
  PARAKEET_ARTIFACT,
  READABLE_MODEL_ARTIFACT,
  READABLE_VOCABULARY_ARTIFACT,
  REMOVED_ARTIFACTS,
  WHISPER_TURBO_ARTIFACT,
  catalogArtifact,
  type CatalogArtifact,
} from "./models/catalog.ts";
export {
  DOWNLOAD_POLICY,
  discardDownload,
  downloadArtifact,
  downloadedBytes,
  downloadFile,
  urlAllowed,
  type DownloadableFile,
  type DownloadOptions,
  type DownloadPolicy,
  type DownloadProgress,
  type DownloadResult,
  type HostRule,
} from "./models/download.ts";
export {
  candidateLocations,
  findArtifactFile,
  huggingFaceCachePath,
  type FoundFile,
} from "./models/locate.ts";
export {
  ARTIFACT_LAYOUT,
  DISK_HEADROOM_BYTES,
  MODELS_HOME_RELATIVE,
  ModelStoreError,
  artifactDirectory,
  availableBytes,
  importArtifact,
  listInstalled,
  removeArtifacts,
  modelsDirectory,
  sameVolume,
  sha256File,
  verifyArtifact,
  type ImportMethod,
  type ImportOptions,
  type ImportProgress,
  type ImportResult,
  type InstalledArtifact,
  type InstalledEntry,
  type ModelStoreErrorCode,
  type VerifyOptions,
  type VerifyResult,
} from "./models/store.ts";
export {
  READABLE_FAILED,
  READABLE_FILES,
  READABLE_MODELS,
  readableSizeOf,
  type ReadableSize,
} from "./readable/models.ts";
export {
  DICOW_CAPABILITIES,
  DICOW_LANGUAGES,
  DICOW_MANIFEST,
  DICOW_MODEL,
  DICOW_MODEL_SHA256,
  DICOW_RESOURCES,
  DICOW_RUNTIME,
  createDicowEngine,
  type DicowEngineOptions,
} from "./dicow.ts";
export {
  NEMOTRON_CAPABILITIES,
  NEMOTRON_MANIFEST,
  NEMOTRON_RESOURCES,
  createNemotronEngine,
  type NemotronEngineOptions,
} from "./nemotron.ts";
export {
  PARAKEET_CAPABILITIES,
  PARAKEET_MANIFEST,
  PARAKEET_RESOURCES,
  createParakeetEngine,
  type ParakeetEngineOptions,
} from "./parakeet.ts";
export { nemotronProgress } from "./nemotron-progress.ts";
export { repairWordTimes } from "./nemotron-times.ts";
export { SPEECH_CPP_RUNTIME } from "./speech-cpp/runtime.ts";
export { TRANSCRIBE_CPP_RUNTIME } from "./transcribe-cpp/runtime.ts";
export {
  TRANSCRIBE_MODELS,
  createTranscribeEngine,
  transcribeManifest,
  transcribeModel,
  type TranscribeEngineOptions,
  type TranscribeModel,
} from "./transcribe-cpp/engine.ts";
export {
  DEFAULT_DICTATION_MODEL,
  DICTATION_MODELS,
  dictationEngineFor,
  type DictationEngineDeps,
  type DictationModel,
} from "./dictation-models.ts";
export {
  assertNoWorkerProcess,
  findWorkerProcesses,
  killStaleWorker,
  stopWorkerProcesses,
  type StaleWorkerOutcome,
  type StopWorkersOptions,
  type StopWorkersReport,
} from "./speech-cpp/stale-worker.ts";
export {
  CHUNK_SECONDS,
  SPEECH_WORKER_DEADLINES,
  createSpeechWorkerEngine,
  type SpeechWorkerDeadlines,
  type SpeechWorkerEngineOptions,
  type SpeechWorkerExit,
} from "./speech-cpp/worker-engine.ts";
export { shareEngine } from "./shared-engine.ts";
export {
  type AssistantAccount,
  type AssistantAccountKind,
  type AssistantErrorCode,
  type AssistantEvent,
  type AssistantFailure,
  type AssistantListener,
  type AssistantModel,
  type AssistantProvider,
  type AssistantProviderId,
  type AssistantSession,
  type AssistantSessionOptions,
  type AssistantState,
  type AssistantStatus,
  type McpHttpServer,
  type McpServerConfig,
  type McpStdioServer,
} from "./assistants/contract.ts";
export {
  CLAUDE_LOCKED_ARGUMENTS,
  CLAUDE_MIN_VERSION,
  claudeSessionArguments,
  createClaudeProvider,
  readClaudeAccessToken,
  refreshClaudeSignIn,
  signInRefresher,
  type ClaudeProviderOptions,
} from "./assistants/claude.ts";
export {
  CLAUDE_TEXT_CAPABILITIES,
  claudeTextArguments,
  createClaudeTextEngine,
  type ClaudeTextEngineOptions,
} from "./assistants/claude-text.ts";
export {
  groupSignal,
  makeLocator,
  unconfined,
  type Confine,
  type ConfinedCommand,
  type Environment,
  type Located,
} from "./assistants/processes.ts";
export {
  ANTIGRAVITY_KEYCHAIN_TOOL,
  CLAUDE_HOSTS,
  CODEX_HOSTS,
  CODEX_ROOTS,
  antigravityConfinement,
  claudeConfinement,
  codexConfinement,
  confinementProfile,
  confinedCommand,
  installOf,
  sweepConfinedFolders,
  type Confinement,
} from "./assistants/confine.ts";
export {
  ANTIGRAVITY_MIN_VERSION,
  ANTIGRAVITY_RECOMMENDED_MODEL,
  antigravityModels,
  antigravitySupported,
  antigravityVersion,
  createAntigravityProvider,
  type AntigravityProviderOptions,
} from "./assistants/antigravity-detect.ts";
export {
  ANTIGRAVITY_ASK_AGENT,
  ANTIGRAVITY_ASK_SERVER,
  ANTIGRAVITY_ASK_SETTINGS,
  ANTIGRAVITY_ASK_TOOLS,
  antigravityAskAgent,
  antigravityAskArguments,
  antigravityMcpConfig,
  openAntigravitySession,
  sondineToolSchemas,
  type AntigravityAskOptions,
  type SondineTool,
} from "./assistants/antigravity-ask.ts";
export {
  ANTIGRAVITY_RELAYS,
  ANTIGRAVITY_ROUTES,
  ANTIGRAVITY_UPSTREAM,
  callAllowed,
  callsIn,
  declaredTools,
  gateCertificate,
  mcpAllowed,
  startAntigravityGate,
  type AntigravityGate,
  type GateRefusal,
} from "./assistants/antigravity-gate.ts";
export {
  ANTIGRAVITY_JOURNAL_AGENT,
  ANTIGRAVITY_JOURNAL_TOOLS,
  ANTIGRAVITY_TEXT_CAPABILITIES,
  antigravityTextArguments,
  createAntigravityTextEngine,
  type AntigravityTextEngineOptions,
} from "./assistants/antigravity-text.ts";
export {
  CODEX_MIN_VERSION,
  CODEX_RECOMMENDED_MODEL,
  codexAccountKind,
  codexSupported,
  codexVersion,
  createCodexProvider,
  type CodexProviderOptions,
} from "./assistants/codex-detect.ts";
export {
  CODEX_ALLOWED_TOOLS,
  checkCodexAsk,
  checkCodexTools,
  codexCatalogIn,
  codexCheckKey,
  codexModelFingerprint,
  liveCodexCatalog,
  offeredTools,
  type CodexCheckResult,
} from "./assistants/codex-check.ts";
export {
  CODEX_ASK_ARGUMENTS,
  codexThreadConfig,
  openCodexSession,
} from "./assistants/codex-ask.ts";
export {
  CODEX_FRESH_MARGIN_MS,
  codexAuthFile,
  codexHome,
  codexSignInFresh,
  codexSignInRefresher,
  readCodexSignIn,
  refreshCodexSignIn,
  type CodexSignIn,
} from "./assistants/codex.ts";
export {
  CODEX_TEXT_CAPABILITIES,
  codexTextArguments,
  createCodexTextEngine,
  type CodexTextEngineOptions,
} from "./assistants/codex-text.ts";
export {
  egressProxyOnDemand,
  startEgressProxy,
  type EgressProxy,
  type EgressRefusal,
} from "./assistants/egress-proxy.ts";
export {
  detectOtherProviders,
  OTHER_CLIS,
  type OtherProviderId,
  type OtherProviderStatus,
} from "./assistants/others.ts";
export { LLAMA_CPP_RUNTIME } from "./llama-cpp/runtime.ts";
export {
  LLAMA_SERVER_DEADLINES,
  createLlamaServerEngine,
  type LlamaServerDeadlines,
  type LlamaServerEngineOptions,
  type LlamaServerExit,
} from "./llama-cpp/server-engine.ts";
export {
  JOURNAL_CAPABILITIES,
  JOURNAL_MANIFEST,
  JOURNAL_RESOURCES,
  assertNoServerProcess,
  createJournalEngine,
  type JournalEngineOptions,
} from "./journal-model.ts";
export {
  CLEANUP_CAPABILITIES,
  CLEANUP_MANIFEST,
  CLEANUP_RESOURCES,
  createCleanupEngine,
  type CleanupEngineOptions,
} from "./cleanup-model.ts";
export {
  SAME_MOMENT_THRESHOLDS,
  createEnvelopeDetector,
  type SameMomentDetector,
  type SameMomentMeasure,
  type SameMomentSearch,
  type SameMomentThresholds,
  type SameMomentVerdict,
} from "./same-moment/detector.ts";
export {
  SELF_ECHO_THRESHOLDS,
  createSelfEchoDetector,
  type SelfEchoDetector,
  type SelfEchoInput,
  type SelfEchoSpan,
  type SelfEchoThresholds,
  type SelfEchoVerdict,
} from "./self-echo/detector.ts";
export {
  ENVELOPE_FRAME_MS,
  ENVELOPE_SAMPLE_RATE,
  ENVELOPE_SILENT_DB,
  EnvelopeBuilder,
  envelopeOf,
  type Envelope,
} from "./same-moment/envelope.ts";
