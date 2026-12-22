// sondine-readable, DiCoW's capitals and punctuation on this Mac (ADR 067),
// shipped as `Contents/Helpers/Sondine Readable.app`. build-mac.mjs builds it
// with `swift build` (native/Sources/sondine-readable), linked statically
// against ONNX Runtime as `CSondineOnnx` is, and puts ONNX Runtime's MIT
// license in its Resources; check-package.mjs checks both. Plain data, no
// imports: Node runs this file from the build scripts.
export const READABLE_RUNTIME = {
  app: "Sondine Readable.app",
  bundleId: "app.sondine.readable",
  executable: "sondine-readable",
  /** native/Package.swift's `onnxruntime` binary target. */
  onnxRuntime: { name: "ONNX Runtime", version: "1.24.2", license: "MIT" },
  /**
   * Copied from the unpacked binary target under native/.build (`path`) into
   * the app's Resources (`file`).
   */
  notices: [
    {
      file: "LICENSE-onnxruntime.txt",
      path: ".build/artifacts/native/onnxruntime/LICENSE",
      sha256: "2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c",
    },
  ],
} as const;
