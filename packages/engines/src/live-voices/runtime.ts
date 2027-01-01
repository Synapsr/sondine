// Sondine's live worker (ADR 068, native/live-worker): who is speaking, as it
// is said, on speech.cpp's library from the pinned archive
// (speech-cpp/runtime.ts). Plain data, no imports: Node runs this file from
// the build script.
export const LIVE_RUNTIME = {
  app: "Sondine Live.app",
  identifier: "app.sondine.live",
  executable: "sondine-live",
} as const;
