// transcribe.cpp, the runtime of the dictation models besides Parakeet (ADR
// 056 "The engines"), shipped as `Contents/Helpers/Sondine Transcribe.app`.
// apps/desktop/scripts/transcribe-worker.mjs fetches this revision, checks
// it, builds its static libraries (Metal, Release) and links Sondine's own
// worker (native/transcribe-worker), which speaks speech.cpp's worker
// protocol 3; the worker client checks that the running worker reports
// `version`. Plain data, no imports: Node runs this file from the build script.
export const TRANSCRIBE_CPP_RUNTIME = {
  name: "transcribe.cpp",
  /** `transcribe_version()` at the revision: what the worker's `ready` reports. */
  version: "0.6.0",
  repository: "https://github.com/anomalyco/transcribe.cpp",
  /**
   * The revision Hex ships: upstream 0.6.0 (Cohere Transcribe 2) and Hex's
   * four patches, on its fork's branch hex/0.6.0-cohere-v2.
   */
  revision: "5c01a045f55ba0068b61f1a82a2628aa7bf8919f",
  /** The protocol Sondine's worker speaks (speech.cpp's docs/worker.md). */
  workerProtocol: 3,
  executable: "sondine-transcribe-worker",
  license: "MIT",
  /**
   * Copied from the checkout at the revision (`path`) into the app's
   * Resources (`file`): transcribe.cpp's license, and those of what it
   * vendors and links statically (ggml, miniz, Silero VAD), with its own
   * summary of them.
   */
  notices: [
    {
      file: "LICENSE.txt",
      path: "LICENSE",
      sha256: "86a53633b56f6b029d3cb42158bcc7aac0cdff898aceb13e83b93e368bbc4ac6",
    },
    {
      file: "third-party-notices/ggml-LICENSE",
      path: "ggml/LICENSE",
      sha256: "94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d",
    },
    {
      file: "third-party-notices/miniz-LICENSE",
      path: "src/third_party/miniz/LICENSE",
      sha256: "6f20fa7672b00e2e975c291df737cf227addf3ad32e36fef3fe0f416e4664d3d",
    },
    {
      file: "third-party-notices/silero-vad-LICENSE",
      path: "src/third_party/silero_vad/LICENSE",
      sha256: "2e63e9a38b6e8fc0c7bc37ce174caca1862870856c6daf5697cfb785e925520b",
    },
    {
      file: "third-party-notices/THIRD-PARTY-LICENSES.md",
      path: "THIRD-PARTY-LICENSES.md",
      sha256: "3e1feb08b09149d34b58e1a433c01dc42b33f2479304cc3997936fa9e1eb8881",
    },
  ],
} as const;
