/**
 * The models that write capitals and punctuation over DiCoW's text (ADR 066),
 * 1-800-BAD-CODE's, in int8 on the CPU. `apps/bench/src/asr/dicow-native/quantize-readable.py`
 * makes `q8.onnx` from the pinned revision; both files are checked by SHA-256.
 */
export const READABLE_MODELS = {
  large: {
    repoId: "1-800-BAD-CODE/xlm-roberta_punctuation_fullstop_truecase",
    revision: "d1769a597ce8dfaa070d436bc67d4ee761f58884",
    license: "Apache-2.0",
    modelSha256: "fe1f2776f183f0cc28374642e116d986590f95fa8883679a2f2b3542f02a086c",
    vocabularySha256: "7f944d0be93b275f62e1913fd409f378ddbba108e57fe4a9cb47e8c047f6bef1",
  },
  small: {
    repoId: "1-800-BAD-CODE/punct_cap_seg_47_language",
    revision: "1b9d51fc7989ebc61e844d407d9dadd08ff4ba28",
    license: "Apache-2.0",
    modelSha256: "d141c73209df6f2c54ffe2ee0feda1c1c5c43f9cddc54d2292571b87d047ae19",
    vocabularySha256: "1bc15b6e5fd80dfac9999582ce3efcad2ac1f7cf4e0e9769b329f5de9ca5af47",
  },
} as const;

export type ReadableSize = keyof typeof READABLE_MODELS;

/** The files of a model's folder. */
export const READABLE_FILES = { model: "q8.onnx", vocabulary: "sp.model" } as const;

/** Which of the two models these files are; null for any other. */
export function readableSizeOf(modelSha256: string, vocabularySha256: string): ReadableSize | null {
  for (const size of ["large", "small"] as const) {
    const model = READABLE_MODELS[size];
    if (model.modelSha256 === modelSha256 && model.vocabularySha256 === vocabularySha256)
      return size;
  }
  return null;
}

/** How a transcript's `runtime` ends when the marks could not be written, and its text is the engine's own. */
export const READABLE_FAILED = ", readable failed";
