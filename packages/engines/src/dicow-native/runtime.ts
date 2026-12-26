// whisper.cpp and Sondine's patch, the runtime of DiCoW on this Mac (ADR
// 067), shipped as `Contents/Helpers/Sondine DiCoW.app`.
// apps/desktop/scripts/dicow-worker.mjs fetches this revision, checks it,
// applies native/dicow-worker/whisper-cpp-dicow.patch (checked by its
// sha256), builds the static libraries (Metal, Release, kernels compiled
// ahead) and links Sondine's worker (native/dicow-worker), which speaks
// speech.cpp's worker protocol 3; the worker client checks that the running
// worker reports `version`. Plain data, no imports: Node runs this file from
// the build script.
export const DICOW_NATIVE_RUNTIME = {
  name: "whisper.cpp",
  /** `whisper_version()` at the revision: what the worker's `ready` reports. */
  version: "1.8.3",
  repository: "https://github.com/ggml-org/whisper.cpp",
  /** Tag v1.8.3. */
  revision: "2eeeba56e9edd762b4b38467bab96c2517163158",
  /**
   * Sondine's patch on that revision (native/dicow-worker): DiCoW's 33
   * diagonal FDDT layers and STNO input, the early <|endoftext|> rule, the
   * full 448-token window, exact GELU, generation.py's segment slicing,
   * silent windows skipped, the loop guard, and voices decoded together
   * (whisper_full_voices). Under the repository's license (ADR 067).
   */
  patch: {
    path: "whisper-cpp-dicow.patch",
    sha256: "a392b4f5ada7d78bd63b90466e8053c2ccdf7f9d9d78f6bbcf8826b5fa4da4ac",
  },
  /** The protocol Sondine's worker speaks (speech.cpp's docs/worker.md). */
  workerProtocol: 3,
  executable: "sondine-dicow-worker",
  license: "MIT",
  /**
   * Copied from the checkout at the revision (`path`) into the app's
   * Resources (`file`): whisper.cpp's license, which covers the ggml it
   * vendors (the same authors, the same text).
   */
  notices: [
    {
      file: "LICENSE.txt",
      path: "LICENSE",
      sha256: "e562a2ddfaf8280537795ac5ecd34e3012b6582a147ef69ba6a6a5c08c84757d",
    },
  ],
} as const;
