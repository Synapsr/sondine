import type { ArtifactRef } from "../contract.ts";
import { READABLE_FILES, READABLE_MODELS } from "../readable/models.ts";
import {
  APACHE_2_0_LICENSE,
  CC_BY_4_0_LICENSE,
  NEMOTRON_OPENMDW_LICENSE,
  NEMOTRON_STREAMING_OPENMDW_LICENSE,
  QWEN_APACHE_2_0_LICENSE,
  WHISPER_MIT_LICENSE,
} from "./license-texts.ts";

/**
 * Model artifacts Sondine knows, each pinned to one upstream file (ADR 016
 * "Models"). An installed file is the artifact only when its size and sha256
 * match; the license and notices are kept next to it.
 */
export interface CatalogArtifact extends ArtifactRef {
  readonly label: string;
  /** Name of the weights file inside the artifact's directory. */
  readonly fileName: string;
  /** The pinned upstream file; only a download the user starts may fetch it (ADR 002). */
  readonly url: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly license: {
    /** SPDX id, or the license's own name when SPDX has none. */
    readonly id: string;
    readonly text: string;
    readonly sha256: string;
    /** The license as published upstream at the pinned revision, for a link next to the text. */
    readonly url: string;
  };
  /** Copyright and origin notices the license requires us to keep. */
  readonly notices: string;
  /** ADR 005: OpenMDW weights are downloaded by the user, never bundled. */
  readonly distribution: "user-download" | "bundled";
  readonly minimumMemoryBytes: number;
  /**
   * Home-relative paths where this exact file may already sit, looked at
   * besides the Hugging Face cache (`locate.ts`). Never a disk scan.
   */
  readonly knownLocations: readonly string[];
  /**
   * `final`: the transcript every episode needs, so onboarding asks for it.
   * `live`: near-live text, only for the setting that turns it on.
   * `journal`: the daily journal's language model (ADR 028), from Settings ▸ Journal.
   * `dictation`: a model of Sondine's dictation (ADR 056) besides Parakeet, on demand.
   * `dicow`: DiCoW's transcription on this Mac (ADR 067), when the user picks it.
   * `cleanup`: the dictation's cleanup on this Mac (ADR 064), from Settings ▸ Dictée.
   */
  readonly role: "final" | "live" | "journal" | "dictation" | "dicow" | "cleanup";
  /**
   * The artifact that takes this one's place: this one keeps working for
   * whoever has it until that one is verified, then core erases it. It is
   * offered to no one, neither downloaded nor imported.
   */
  readonly replacedBy?: string;
}

export const NEMOTRON_ARTIFACT: CatalogArtifact = {
  artifactId: "nemotron-3.5-transcribe-30b-iq4nl",
  // The upstream repository's revision, shortened.
  version: "55d2890",
  label: "Nemotron 3.5 Transcribe 30B (IQ4_NL)",
  fileName: "model.gguf",
  url: "https://huggingface.co/sakasegawa/NVIDIA-Nemotron-3.5-Transcribe-30B-A4B-GGUF/resolve/55d289085ed6b1acd1cfd2e6cf279fdeb32fee5f/NVIDIA-Nemotron-3.5-Transcribe-30B-A4B-IQ4_NL.gguf",
  sizeBytes: 18_997_225_856,
  sha256: "9688cee08c96ee0f54c0cc1cb07856307a79097fb0088cdb8fb31de6dd26c2be",
  license: {
    id: "OpenMDW-1.1",
    text: NEMOTRON_OPENMDW_LICENSE,
    sha256: "18c3a96fd1ee779263aa9210e3d962d5899511890254f3f3efd70ece81d89866",
    url: "https://huggingface.co/sakasegawa/NVIDIA-Nemotron-3.5-Transcribe-30B-A4B-GGUF/blob/55d289085ed6b1acd1cfd2e6cf279fdeb32fee5f/LICENSE",
  },
  notices: `NVIDIA Nemotron 3.5 Transcribe 30B-A4B
Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
Licensed under the OpenMDW License Agreement, version 1.1 (LICENSE.txt).

Source model: https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Transcribe-30B-A4B
(revision ef905575a106fdad904f3b0ce661dccad654607d).
GGUF conversion for speech.cpp, IQ4_NL weights, by Sakasegawa:
https://huggingface.co/sakasegawa/NVIDIA-Nemotron-3.5-Transcribe-30B-A4B-GGUF
(revision 55d289085ed6b1acd1cfd2e6cf279fdeb32fee5f).
`,
  distribution: "user-download",
  // ADR 005: release 1 targets 32 GB Macs.
  minimumMemoryBytes: 32 * 1024 ** 3,
  knownLocations: [
    // The M0 spike's copy (Sondine's earlier prototype), which the real-engine test also reads.
    "Library/Application Support/com.sondine.desktop.next/models/nemotron-3.5-transcribe/0.9.3-iq4nl/external/model.gguf",
  ],
  role: "final",
};

/**
 * Near-live text and Sondine's dictation (ADR 018, ADR 056): small and fast,
 * one person at a time, no speakers. Moondream's Parakeet Ultra, v3 trained
 * further, in speech.cpp's layout: 26.27 % tcpWER on SUMM-RE's eight meetings
 * against v3's 31.46 % (bench/results/live-voices-2026-12-31.md, part 3).
 */
export const PARAKEET_ULTRA_ARTIFACT: CatalogArtifact = {
  artifactId: "parakeet-ultra-f16",
  // The GGUF repository's revision, shortened.
  version: "8315d48",
  label: "Parakeet Ultra (F16)",
  fileName: "model.gguf",
  url: "https://huggingface.co/Synapsr/parakeet-ultra-speech-cpp-gguf/resolve/8315d4861cda6b1f791f069ece03e4cc7c03d983/parakeet-ultra-F16.gguf",
  sizeBytes: 1_255_370_656,
  sha256: "100a8db398ea951350643fb9fd5798575230820765eb73d47e045758f223029a",
  license: {
    id: "CC-BY-4.0",
    text: CC_BY_4_0_LICENSE,
    sha256: "9ba9550ad48438d0836ddab3da480b3b69ffa0aac7b7878b5a0039e7ab429411",
    url: "https://creativecommons.org/licenses/by/4.0/legalcode.txt",
  },
  notices: `parakeet-ultra, post-trained by Moondream from NVIDIA's parakeet-tdt-0.6b-v3.
parakeet-tdt-0.6b-v3: Copyright (c) NVIDIA CORPORATION & AFFILIATES.
Licensed under Creative Commons Attribution 4.0 International (LICENSE.txt).

Source models: https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3, and
https://huggingface.co/moondream/parakeet-ultra
(revision 73175eb7aeb0d82f1e2a6b53b3aabc10a90bcd0b).
Its settings, vocabulary and mel filterbank come from Sakasegawa's GGUF of
parakeet-tdt-0.6b-v3 for speech.cpp:
https://huggingface.co/sakasegawa/parakeet-tdt-0.6b-v3-GGUF
(revision b7ed82dbfba6e63da0ef9cf5104f5fc67da44414).
Changes made by Sondine: Moondream's weights written in speech.cpp's GGUF
layout, F16 and F32, as speech.cpp's converter does (the gated convolution
split in two, the batch norm folded into the depthwise convolution, the LSTM's
two biases summed), the voice activity head left out; no weight retrained
(apps/bench/src/asr/live-voices/ultra.py rebuilds the file byte for byte):
https://huggingface.co/Synapsr/parakeet-ultra-speech-cpp-gguf
(revision 8315d4861cda6b1f791f069ece03e4cc7c03d983).
`,
  distribution: "user-download",
  minimumMemoryBytes: 8 * 1024 ** 3,
  knownLocations: [
    // The bench's pinned copy (apps/bench/src/asr/assets.ts).
    "Library/Caches/sondine-bench/models/parakeet-ultra/parakeet-ultra-F16.gguf",
  ],
  role: "live",
};

/**
 * Parakeet TDT 0.6B v3, the light model until 2027-01-01: it keeps writing
 * for whoever has it until Parakeet Ultra is verified, then core erases it.
 */
export const PARAKEET_V3_ARTIFACT: CatalogArtifact = {
  artifactId: "parakeet-tdt-0.6b-v3-f16",
  // The upstream repository's revision, shortened.
  version: "b7ed82d",
  label: "Parakeet TDT 0.6B v3 (F16)",
  fileName: "model.gguf",
  url: "https://huggingface.co/sakasegawa/parakeet-tdt-0.6b-v3-GGUF/resolve/b7ed82dbfba6e63da0ef9cf5104f5fc67da44414/parakeet-tdt-0.6B-v3-F16.gguf",
  sizeBytes: 1_255_370_688,
  sha256: "7b74de31ac48427934104f0d074613f8d759d7d108777c114476346789d94426",
  license: {
    id: "CC-BY-4.0",
    text: CC_BY_4_0_LICENSE,
    sha256: "9ba9550ad48438d0836ddab3da480b3b69ffa0aac7b7878b5a0039e7ab429411",
    url: "https://creativecommons.org/licenses/by/4.0/legalcode.txt",
  },
  notices: `parakeet-tdt-0.6b-v3
Copyright (c) NVIDIA CORPORATION & AFFILIATES.
Licensed under Creative Commons Attribution 4.0 International (LICENSE.txt).

Source model: https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3
GGUF conversion for speech.cpp, F16 weights, by Sakasegawa:
https://huggingface.co/sakasegawa/parakeet-tdt-0.6b-v3-GGUF
(revision b7ed82dbfba6e63da0ef9cf5104f5fc67da44414). Sondine uses the file unchanged.
`,
  distribution: "user-download",
  minimumMemoryBytes: 8 * 1024 ** 3,
  // Never looked for: it is not offered any more.
  knownLocations: [],
  role: "live",
  replacedBy: PARAKEET_ULTRA_ARTIFACT.artifactId,
};

/** The light model's files, the one to use first: Ultra, then v3 while Ultra is not there. */
export const PARAKEET_ARTIFACTS: readonly CatalogArtifact[] = [
  PARAKEET_ULTRA_ARTIFACT,
  PARAKEET_V3_ARTIFACT,
];

/** Whether `artifactId` is one of the light model's files (`PARAKEET_ARTIFACTS`). */
export const isParakeetArtifact = (artifactId: string): boolean =>
  PARAKEET_ARTIFACTS.some((artifact) => artifact.artifactId === artifactId);

/**
 * The daily journal and commitments (ADR 028): Qwen3.5 9B, chosen on Téo's
 * days against Gemma 4 E4B and Ministral 3 14B
 * (`bench/results/journal-2026-11-09.md`).
 */
export const JOURNAL_ARTIFACT: CatalogArtifact = {
  artifactId: "qwen3.5-9b-q4km",
  // The GGUF repository's revision, shortened.
  version: "3885219",
  label: "Qwen3.5 9B (Q4_K_M)",
  fileName: "model.gguf",
  url: "https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/3885219b6810b007914f3a7950a8d1b469d598a5/Qwen3.5-9B-Q4_K_M.gguf",
  sizeBytes: 5_680_522_464,
  sha256: "03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8",
  license: {
    id: "Apache-2.0",
    text: QWEN_APACHE_2_0_LICENSE,
    // The text with LF line endings (upstream's file is CRLF, see license-texts.ts).
    sha256: "50cbab8a892c5f2993b8c7351a99182507472def3b1374558308605d99b86b32",
    url: "https://huggingface.co/Qwen/Qwen3.5-9B/blob/c202236235762e1c871ad0ccb60c8ee5ba337b9a/LICENSE",
  },
  notices: `Qwen3.5-9B
Copyright 2026 Alibaba Cloud.
Licensed under the Apache License, Version 2.0 (LICENSE.txt).

Source model: https://huggingface.co/Qwen/Qwen3.5-9B
(revision c202236235762e1c871ad0ccb60c8ee5ba337b9a).
GGUF conversion, Q4_K_M weights, by Unsloth:
https://huggingface.co/unsloth/Qwen3.5-9B-GGUF
(revision 3885219b6810b007914f3a7950a8d1b469d598a5). Sondine uses the file unchanged.
`,
  distribution: "user-download",
  // 6.3 GB at its peak, never beside Nemotron (ADR 028).
  minimumMemoryBytes: 16 * 1024 ** 3,
  knownLocations: [
    // The journal bench's pinned copy (apps/bench journal).
    "Library/Caches/sondine-bench/models/textgen/qwen3.5-9b-q4_k_m.gguf",
  ],
  role: "journal",
};

/**
 * The dictation's cleanup on this Mac (ADR 064): Qwen3.5 4B, the light
 * level's best on the invented set (every filler, 89 % of self-corrections,
 * nothing invented, no order obeyed), 0.85 s warm at the median against the
 * 9B's 1.8 s (`bench/results/dictation-cleanup-2026-12-10.md`).
 */
export const CLEANUP_ARTIFACT: CatalogArtifact = {
  artifactId: "qwen3.5-4b-q4km",
  // The GGUF repository's revision, shortened.
  version: "e87f176",
  label: "Qwen3.5 4B (Q4_K_M)",
  fileName: "model.gguf",
  url: "https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/e87f176479d0855a907a41277aca2f8ee7a09523/Qwen3.5-4B-Q4_K_M.gguf",
  sizeBytes: 2_740_937_888,
  sha256: "00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4",
  license: {
    id: "Apache-2.0",
    // The same text as Qwen3.5 9B's, byte for byte once in LF.
    text: QWEN_APACHE_2_0_LICENSE,
    sha256: "50cbab8a892c5f2993b8c7351a99182507472def3b1374558308605d99b86b32",
    url: "https://huggingface.co/Qwen/Qwen3.5-4B/blob/851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a/LICENSE",
  },
  notices: `Qwen3.5-4B
Copyright 2026 Alibaba Cloud.
Licensed under the Apache License, Version 2.0 (LICENSE.txt).

Source model: https://huggingface.co/Qwen/Qwen3.5-4B
(revision 851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a).
GGUF conversion, Q4_K_M weights, by Unsloth:
https://huggingface.co/unsloth/Qwen3.5-4B-GGUF
(revision e87f176479d0855a907a41277aca2f8ee7a09523). Sondine uses the file unchanged.
`,
  distribution: "user-download",
  // 3 GB resident while it works, beside Parakeet and the helper (ADR 064).
  minimumMemoryBytes: 16 * 1024 ** 3,
  knownLocations: [
    // The cleanup study's copy (bench/results/dictation-cleanup-2026-12-10.md).
    "Library/Caches/sondine-bench/models/textgen/qwen3.5-4b-q4_k_m.gguf",
  ],
  role: "cleanup",
};

/** Hex keeps the same files under their upstream names (ADR 056 "The engines"). */
const hexModel = (fileName: string) => `Library/Application Support/hex/models/${fileName}`;

/**
 * Dictation (ADR 056), on transcribe.cpp: Cohere Transcribe 2, 2.15B
 * parameters, 14 languages, which it detects itself. Neither GGUF repository
 * of Cohere Transcribe 2 holds a license file; both cards name Apache-2.0, as
 * Cohere Labs' own do.
 */
export const COHERE_TRANSCRIBE_2_ARTIFACT: CatalogArtifact = {
  artifactId: "cohere-transcribe-2.0-q8",
  // The GGUF repository's revision, shortened.
  version: "c5ee570",
  label: "Cohere Transcribe 2 (Q8_0)",
  fileName: "model.gguf",
  url: "https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf/resolve/c5ee570b152bafdede71a08da15a10526d889209/cohere-transcribe-2.0-Q8_0.gguf",
  sizeBytes: 2_352_361_856,
  sha256: "5541edf296d1c2eac72aa299d653ad750dc1161c8986e1a3df560c3f1507d9ca",
  license: {
    id: "Apache-2.0",
    text: APACHE_2_0_LICENSE,
    sha256: "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
    url: "https://www.apache.org/licenses/LICENSE-2.0.txt",
  },
  notices: `cohere-transcribe-2.0
Copyright (c) 2026 Cohere Labs.
Licensed under the Apache License, Version 2.0 (LICENSE.txt), as its model card states.

Source model: https://huggingface.co/CohereLabs/cohere-transcribe-2.0
(revision 2562dea).
GGUF conversion for transcribe.cpp, Q8_0 weights, by handy-computer:
https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf
(revision c5ee570b152bafdede71a08da15a10526d889209). Sondine uses the file unchanged.
`,
  distribution: "user-download",
  minimumMemoryBytes: 16 * 1024 ** 3,
  knownLocations: [hexModel("cohere-transcribe-2.0-Q8_0.gguf")],
  role: "dictation",
};

/** Dictation (ADR 056): Cohere Transcribe 2 Nano, 0.45B parameters, the same 14 languages, detected. */
export const COHERE_TRANSCRIBE_2_NANO_ARTIFACT: CatalogArtifact = {
  artifactId: "cohere-transcribe-2.0-nano-q8",
  // The GGUF repository's revision, shortened.
  version: "e964315",
  label: "Cohere Transcribe 2 Nano (Q8_0)",
  fileName: "model.gguf",
  url: "https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/e964315c3683c5c767418452ccce0819f455ac11/cohere-transcribe-2.0-nano-Q8_0.gguf",
  sizeBytes: 527_797_280,
  sha256: "2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89",
  license: {
    id: "Apache-2.0",
    text: APACHE_2_0_LICENSE,
    sha256: "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
    url: "https://www.apache.org/licenses/LICENSE-2.0.txt",
  },
  notices: `cohere-transcribe-2.0-nano
Copyright (c) 2026 Cohere Labs.
Licensed under the Apache License, Version 2.0 (LICENSE.txt), as its model card states.

Source model: https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano
(revision f99c597).
GGUF conversion for transcribe.cpp, Q8_0 weights, by handy-computer:
https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf
(revision e964315c3683c5c767418452ccce0819f455ac11). Sondine uses the file unchanged.
`,
  distribution: "user-download",
  minimumMemoryBytes: 8 * 1024 ** 3,
  knownLocations: [hexModel("cohere-transcribe-2.0-nano-Q8_0.gguf")],
  role: "dictation",
};

/**
 * Dictation (ADR 056), on transcribe.cpp: Cohere Transcribe 03-2026, 14
 * languages and no language detection (the worker picks one, see
 * native/transcribe-worker). Cohere Transcribe 2 replaces it: it stays for
 * whoever chose it, and is offered to no one else (`retired` in
 * dictation-models.ts).
 */
export const COHERE_TRANSCRIBE_ARTIFACT: CatalogArtifact = {
  artifactId: "cohere-transcribe-03-2026-q8",
  // The GGUF repository's revision, shortened.
  version: "7353b60",
  label: "Cohere Transcribe 03-2026 (Q8_0)",
  fileName: "model.gguf",
  url: "https://huggingface.co/handy-computer/cohere-transcribe-03-2026-gguf/resolve/7353b6040bdc1be9e5a3823d99d5fe12afe88264/cohere-transcribe-03-2026-Q8_0.gguf",
  sizeBytes: 2_410_655_232,
  sha256: "931916663432fd895423a4291a8400221802b288967ca2d435fc5e3141c9e71e",
  license: {
    id: "Apache-2.0",
    text: APACHE_2_0_LICENSE,
    sha256: "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
    url: "https://huggingface.co/handy-computer/cohere-transcribe-03-2026-gguf/blob/7353b6040bdc1be9e5a3823d99d5fe12afe88264/LICENSE",
  },
  notices: `cohere-transcribe-03-2026
Copyright (c) 2026 Cohere Labs.
Licensed under the Apache License, Version 2.0 (LICENSE.txt).

Source model: https://huggingface.co/CohereLabs/cohere-transcribe-03-2026
(revision 76b8b23).
GGUF conversion for transcribe.cpp, Q8_0 weights, by handy-computer:
https://huggingface.co/handy-computer/cohere-transcribe-03-2026-gguf
(revision 7353b6040bdc1be9e5a3823d99d5fe12afe88264), whose NOTICE reads:

Modifications: handy-computer converted
https://huggingface.co/CohereLabs/cohere-transcribe-03-2026 at commit 76b8b23
to GGUF for transcribe.cpp (https://github.com/handy-computer/transcribe.cpp).
Conversion repackages the weights, renaming and re-laying-out tensors; the
quantized files (Q8_0, Q6_K, Q5_K_M, Q4_K_M) also store them at reduced
numeric precision. The weights were not retrained or fine-tuned.

Sondine uses the file unchanged.
`,
  distribution: "user-download",
  minimumMemoryBytes: 16 * 1024 ** 3,
  knownLocations: [hexModel("cohere-transcribe-03-2026-Q8_0.gguf")],
  role: "dictation",
};

/** Dictation (ADR 056): Nemotron 3.5 ASR Streaming 0.6B, small and fast, 32 locales. */
export const NEMOTRON_STREAMING_ARTIFACT: CatalogArtifact = {
  artifactId: "nemotron-3.5-asr-streaming-0.6b-q8",
  // The GGUF repository's revision, shortened.
  version: "53ce288",
  label: "Nemotron 3.5 ASR Streaming 0.6B (Q8_0)",
  fileName: "model.gguf",
  url: "https://huggingface.co/handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf/resolve/53ce288f69326b415aeef030cfcb02a08a8096dd/nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf",
  sizeBytes: 751_094_240,
  sha256: "b94545b313b3223fda7b2857a52681da813935c2127643d1e9ff0c23d988089c",
  license: {
    id: "OpenMDW-1.1",
    text: NEMOTRON_STREAMING_OPENMDW_LICENSE,
    sha256: "2ab44b68365473c112f5092211a38f231cb23e50de68b75a13369adbd76a74df",
    url: "https://huggingface.co/handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf/blob/53ce288f69326b415aeef030cfcb02a08a8096dd/LICENSE",
  },
  notices: `nemotron-3.5-asr-streaming-0.6b
Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
Licensed under the OpenMDW License Agreement, version 1.1 (LICENSE.txt).

Source model: https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b
(revision 24b151a).
GGUF conversion for transcribe.cpp, Q8_0 weights, by handy-computer:
https://huggingface.co/handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf
(revision 53ce288f69326b415aeef030cfcb02a08a8096dd), whose NOTICE reads:

Modifications: handy-computer converted
https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b at commit
24b151a to GGUF for transcribe.cpp
(https://github.com/handy-computer/transcribe.cpp). Conversion repackages the
weights, renaming and re-laying-out tensors; the quantized files (Q8_0, Q6_K,
Q5_K_M, Q4_K_M) also store them at reduced numeric precision. The weights were
not retrained or fine-tuned.

Sondine uses the file unchanged.
`,
  // ADR 005: OpenMDW weights are a download the user starts.
  distribution: "user-download",
  minimumMemoryBytes: 8 * 1024 ** 3,
  knownLocations: [hexModel("nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf")],
  role: "dictation",
};

/**
 * Dictation (ADR 056): Whisper large-v3-turbo. Pinned at the revision whose
 * Q8_0 file Hex keeps (306416b); later revisions changed only its metadata
 * and added the LICENSE file, linked here at the revision that added it.
 */
export const WHISPER_TURBO_ARTIFACT: CatalogArtifact = {
  artifactId: "whisper-large-v3-turbo-q8",
  // The GGUF repository's revision, shortened.
  version: "306416b",
  label: "Whisper large-v3-turbo (Q8_0)",
  fileName: "model.gguf",
  url: "https://huggingface.co/handy-computer/whisper-large-v3-turbo-gguf/resolve/306416b9229b0ef0188f81d02f5dd23bb59f17e0/whisper-large-v3-turbo-Q8_0.gguf",
  sizeBytes: 886_381_824,
  sha256: "d5e65f2b0828802ae2c231673d31982cebe3a778c95d9494a9f3efee6bd17448",
  license: {
    id: "MIT",
    text: WHISPER_MIT_LICENSE,
    sha256: "b5d65a59060e68c4ff940e1eddfa6f94b2d68fdf58ed7f4dd57721c997e35e9d",
    url: "https://huggingface.co/handy-computer/whisper-large-v3-turbo-gguf/blob/18ada752005f5fddef499256f9a458d0b37a203a/LICENSE",
  },
  notices: `whisper-large-v3-turbo
Copyright (c) 2022 OpenAI.
Licensed under the MIT License (LICENSE.txt).

Source model: https://huggingface.co/openai/whisper-large-v3-turbo
(revision 41f01f3fe87f28c78e2fbf8b568835947dd65ed9).
GGUF conversion for transcribe.cpp, Q8_0 weights, by handy-computer:
https://huggingface.co/handy-computer/whisper-large-v3-turbo-gguf
(revision 306416b9229b0ef0188f81d02f5dd23bb59f17e0). Sondine uses the file unchanged.
`,
  distribution: "user-download",
  minimumMemoryBytes: 8 * 1024 ** 3,
  knownLocations: [hexModel("whisper-large-v3-turbo-Q8_0.gguf")],
  role: "dictation",
};

/** DiCoW v3.3 large in GGML, as Sondine converted it (ADR 067): one file per quantization. */
const dicowArtifact = (
  quant: "q8_0" | "q5_0",
  sizeBytes: number,
  sha256: string,
): CatalogArtifact => ({
  artifactId: `dicow-v3.3-large-${quant.replace("_0", "")}`,
  // The GGML repository's revision, shortened.
  version: "cde2c7a",
  label: `DiCoW v3.3 large (${quant.toUpperCase()})`,
  fileName: "model.bin",
  url: `https://huggingface.co/Synapsr/dicow-v3.3-large-ggml/resolve/cde2c7a096f9b61d2af096920fb993accd0a749e/ggml-dicow-v3.3-large-${quant}.bin`,
  sizeBytes,
  sha256,
  license: {
    id: "CC-BY-4.0",
    // The same text as Parakeet Ultra's, byte for byte.
    text: CC_BY_4_0_LICENSE,
    sha256: "9ba9550ad48438d0836ddab3da480b3b69ffa0aac7b7878b5a0039e7ab429411",
    url: "https://creativecommons.org/licenses/by/4.0/legalcode.txt",
  },
  // BUT-FIT's card states no copyright line: its authors and license, as written there.
  notices: `DiCoW v3.3 large, developed by BUT Speech@FIT (Brno University of
Technology, Faculty of Information Technology), as its model card states.
Licensed under Creative Commons Attribution 4.0 International (LICENSE.txt).
Paper: Polok et al., « DiCoW: Diarization-conditioned Whisper for target
speaker automatic speech recognition », Computer Speech & Language 95
(2026), doi:10.1016/j.csl.2025.101841.

Source model: https://huggingface.co/BUT-FIT/DiCoW_v3_3_large
(revision e4198692189ff6058eaa1e7b63401911e0d78974), fine-tuned by BUT-FIT
from OpenAI's Whisper large-v3.
Changes made by Sondine: converted to GGML for whisper.cpp, the CTC head
removed, the weights quantized to ${quant.toUpperCase()}, the FDDT layers kept in F32
(native/dicow-worker/weights/reproduce.sh rebuilds the file byte for byte):
https://huggingface.co/Synapsr/dicow-v3.3-large-ggml
(revision cde2c7a096f9b61d2af096920fb993accd0a749e).
`,
  distribution: "user-download",
  minimumMemoryBytes: (quant === "q8_0" ? 16 : 8) * 1024 ** 3,
  knownLocations: [],
  role: "dicow",
});

/**
 * DiCoW on a Mac of 16 GB or more (ADR 067): 17.29 % tcpWER on SUMM-RE's
 * eight meetings against Nemotron's 17.90 %, 2.75 GB at its peak.
 */
export const DICOW_Q8_ARTIFACT: CatalogArtifact = dicowArtifact(
  "q8_0",
  1_657_893_107,
  "6973ac9ba78860c0b50d990a95cb21b38e866247d279c5979f388668ba6bc382",
);

/** DiCoW on a Mac under 16 GB (ADR 067): 17.55 % tcpWER, 2.19 GB at its peak. */
export const DICOW_Q5_ARTIFACT: CatalogArtifact = dicowArtifact(
  "q5_0",
  1_082_495_027,
  "5d98153b438867ee2f84febc7aafad3a6f4608a175333da71ae6f27d5bf09141",
);

/**
 * The int8 weights of the model that writes DiCoW's capitals and punctuation
 * (ADR 067), on Hugging Face as DiCoW's own GGML files are: one revision for
 * both files, and `version` its first seven characters.
 */
const READABLE_REPOSITORY = "Synapsr/xlm-roberta-punctuation-truecase-int8";
const READABLE_REVISION = "212ec283c7840debc700a703b17aa82946aa1591";

/** 1-800-BAD-CODE's model (Apache-2.0), as `quantize-readable.py` makes `q8.onnx` from it. */
const readableArtifact = (
  part: "model" | "vocabulary",
  fileName: string,
  sizeBytes: number,
  sha256: string,
): CatalogArtifact => ({
  artifactId: `xlm-roberta-punctuation-truecase-${part === "model" ? "q8" : "vocabulary"}`,
  version: READABLE_REVISION.slice(0, 7),
  // A model's name, as every label here: the app shows it as it is, in any language.
  label:
    part === "model"
      ? "XLM-RoBERTa Punctuation Truecase (int8)"
      : "XLM-RoBERTa Punctuation Truecase (sp.model)",
  fileName,
  url: `https://huggingface.co/${READABLE_REPOSITORY}/resolve/${READABLE_REVISION}/${fileName}`,
  sizeBytes,
  sha256,
  license: {
    // The published repository's LICENSE, this text; the source's repository
    // holds none, and its card names Apache-2.0.
    id: "Apache-2.0",
    text: APACHE_2_0_LICENSE,
    sha256: "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
    url: `https://huggingface.co/${READABLE_REPOSITORY}/blob/${READABLE_REVISION}/LICENSE`,
  },
  // The card states no copyright line: its author and license, as written there.
  notices: `xlm-roberta_punctuation_fullstop_truecase, developed by 1-800-BAD-CODE, as its
model card states. Licensed under the Apache License, Version 2.0 (LICENSE.txt).

Source model: https://huggingface.co/${READABLE_MODELS.large.repoId}
(revision ${READABLE_MODELS.large.revision}).
${
  part === "model"
    ? `Changes made by Sondine: model.onnx's weights quantized to int8 by ONNX Runtime's
dynamic quantization (apps/bench/src/asr/dicow-native/quantize-readable.py
rebuilds the file byte for byte):`
    : "Sondine uses its sp.model unchanged, from:"
}
https://huggingface.co/${READABLE_REPOSITORY}
(revision ${READABLE_REVISION}).
`,
  distribution: "user-download",
  minimumMemoryBytes: 8 * 1024 ** 3,
  knownLocations: [],
  role: "dicow",
});

/**
 * Capitals and punctuation over DiCoW's words on this Mac (ADR 067), after
 * DiCoW and never beside it: 735 MB at its peak, some 7 s an hour. The large
 * model, as the Cloud's server runs it (ADR 066): one pin for both.
 */
export const READABLE_MODEL_ARTIFACT: CatalogArtifact = readableArtifact(
  "model",
  READABLE_FILES.model,
  278_908_644,
  READABLE_MODELS.large.modelSha256,
);

/** The SentencePiece vocabulary `READABLE_MODEL_ARTIFACT` reads its words with. */
export const READABLE_VOCABULARY_ARTIFACT: CatalogArtifact = readableArtifact(
  "vocabulary",
  READABLE_FILES.vocabulary,
  5_069_059,
  READABLE_MODELS.large.vocabularySha256,
);

/**
 * Who speaks when, before DiCoW (ADR 067): NVIDIA's Nemotron 3 Diarization,
 * a Streaming Sortformer of 99M parameters, in speech.cpp. 13.6 % DER on
 * SUMM-RE, the right number of voices in 8 of 8. One file for both DiCoWs.
 */
export const DIARIZER_ARTIFACT: CatalogArtifact = {
  artifactId: "nemotron-3-diarization-99m-q8",
  // The GGUF repository's revision, shortened.
  version: "9096d41",
  label: "Nemotron 3 Diarization 99M (Q8_0)",
  fileName: "model.gguf",
  url: "https://huggingface.co/sakasegawa/Nemotron-3-Diarization-GGUF/resolve/9096d41cb78bba7ac882b96d453e25239eac692b/Nemotron-3-Diarization-99M-Q8_0.gguf",
  sizeBytes: 106_179_488,
  sha256: "336df6350dce2ea5ff06aa6e2b249d331a859ced13305fbb45c44bdb3c0abe20",
  license: {
    id: "OpenMDW-1.1",
    // The same text as Nemotron 3.5 ASR Streaming's, byte for byte.
    text: NEMOTRON_STREAMING_OPENMDW_LICENSE,
    sha256: "2ab44b68365473c112f5092211a38f231cb23e50de68b75a13369adbd76a74df",
    url: "https://huggingface.co/sakasegawa/Nemotron-3-Diarization-GGUF/blob/9096d41cb78bba7ac882b96d453e25239eac692b/LICENSE.OpenMDW-1.1",
  },
  notices: `Nemotron-3-Diarization
Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
Licensed under the OpenMDW License Agreement, version 1.1 (LICENSE.txt).

Source model: https://huggingface.co/nvidia/Nemotron-3-Diarization
GGUF conversion for speech.cpp, Q8_0 weights, by Sakasegawa:
https://huggingface.co/sakasegawa/Nemotron-3-Diarization-GGUF
(revision 9096d41cb78bba7ac882b96d453e25239eac692b). Sondine uses the file unchanged.
`,
  // ADR 005: OpenMDW weights are a download the user starts.
  distribution: "user-download",
  minimumMemoryBytes: 8 * 1024 ** 3,
  knownLocations: [
    "Library/Caches/sondine-bench/models/nemotron-3-diarization/Nemotron-3-Diarization-99M-Q8_0.gguf",
    "Library/Application Support/sondine-bench/models/nemotron-3-diarization/Nemotron-3-Diarization-99M-Q8_0.gguf",
  ],
  role: "dicow",
};

export const MODEL_CATALOG: readonly CatalogArtifact[] = [
  NEMOTRON_ARTIFACT,
  PARAKEET_ULTRA_ARTIFACT,
  PARAKEET_V3_ARTIFACT,
  DICOW_Q8_ARTIFACT,
  DICOW_Q5_ARTIFACT,
  READABLE_MODEL_ARTIFACT,
  READABLE_VOCABULARY_ARTIFACT,
  DIARIZER_ARTIFACT,
  JOURNAL_ARTIFACT,
  CLEANUP_ARTIFACT,
  COHERE_TRANSCRIBE_2_ARTIFACT,
  NEMOTRON_STREAMING_ARTIFACT,
  WHISPER_TURBO_ARTIFACT,
  COHERE_TRANSCRIBE_2_NANO_ARTIFACT,
  COHERE_TRANSCRIBE_ARTIFACT,
];

/**
 * Artifacts of an engine that is gone: no engine reads them any more, so
 * core deletes their directory under the models folder at launch, and never
 * a file outside it (ADR 067). The dictations' retired models are not here:
 * they stay for whoever chose them (dictation-models.ts).
 */
export const REMOVED_ARTIFACTS: readonly ArtifactRef[] = [
  // Qwen3-ASR 1.7B (Q8_0), the light transcription's text from 16 GB (ADR 062), 2.18 GB.
  { artifactId: "qwen3-asr-1.7b-q8", version: "81e2423" },
];

/** The catalog entry for an artifact id, at `version` or the newest one listed. */
export function catalogArtifact(
  artifactId: string,
  version?: string,
  catalog: readonly CatalogArtifact[] = MODEL_CATALOG,
): CatalogArtifact | undefined {
  return catalog.find(
    (artifact) =>
      artifact.artifactId === artifactId && (version === undefined || artifact.version === version),
  );
}
