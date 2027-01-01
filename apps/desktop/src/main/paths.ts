import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { app } from "electron";

// Where main finds the pieces it launches. Development runs from
// apps/desktop (app.getAppPath()); a packaged app is laid out by
// electron-builder.yml:
//
//   Sondine.app/Contents/Helpers/sondine-audio       extraFiles (signed with its own entitlements)
//   Sondine.app/Contents/Helpers/Sondine Speech.app  extraFiles (speech.cpp, sandboxed, its own signature)
//   Sondine.app/Contents/Helpers/Sondine Transcribe.app extraFiles (transcribe.cpp's dictation worker, sandboxed)
//   Sondine.app/Contents/Helpers/Sondine Text.app    extraFiles (llama.cpp's server for the journal, sandboxed)
//   Sondine.app/Contents/Helpers/Sondine Voice.app   extraFiles (sondine-voice and its model, sandboxed)
//   Sondine.app/Contents/Helpers/Sondine Notch.app   extraFiles (sondine-notch, call context beside the notch, sandboxed)
//   Sondine.app/Contents/Helpers/Sondine Dictation.app extraFiles (sondine-dictation, the dictation key and paste, not sandboxed)
//   Sondine.app/Contents/Helpers/sondine-mcp         extraFiles (agents' relay, sandboxed, its own signature)
//   Sondine.app/Contents/Helpers/sondine-browser     extraFiles (browsers' native host, sandboxed, its own signature)
//   Sondine.app/Contents/Helpers/sondine-lan         extraFiles (paired phones' relay, sandboxed, its own signature)
//   Sondine.app/Contents/Resources/browser-extension extraResources (the unpacked extension)
//   Sondine.app/Contents/Resources/drizzle/          extraResources (migrations)
//   Sondine.app/Contents/Resources/models/           extraResources (bundled VAD model)
//   Sondine.app/Contents/Resources/app.asar          out/{main,preload,renderer} and resources/tray

export function helperExecutable(): string {
  return app.isPackaged
    ? join(process.resourcesPath, "..", "Helpers", "sondine-audio")
    : resolve(app.getAppPath(), "../../native/.build/release/sondine-audio");
}

const SPEECH_APP = "Sondine Speech.app";

/**
 * The speech.cpp worker executable (ADR 016). Packaged: the sandboxed
 * `Sondine Speech.app` that scripts/build-mac.mjs staged and signed.
 * Development: `SONDINE_SPEECH_BINARY` when set, else the app staged by the
 * last `pnpm build:mac` (build/stage), else none and analysis waits.
 */
export function speechExecutable(): string | null {
  if (app.isPackaged) {
    return join(process.resourcesPath, "..", "Helpers", SPEECH_APP, "Contents", "MacOS", "speech");
  }
  const override = process.env.SONDINE_SPEECH_BINARY;
  if (override !== undefined && override !== "") return override;
  const staged = join(
    app.getAppPath(),
    "build",
    "stage",
    SPEECH_APP,
    "Contents",
    "MacOS",
    "speech",
  );
  return existsSync(staged) ? staged : null;
}

const TRANSCRIBE_APP = "Sondine Transcribe.app";
const TRANSCRIBE_WORKER = "sondine-transcribe-worker";

/**
 * The dictation models' worker on transcribe.cpp (ADR 056). Packaged: the
 * sandboxed `Sondine Transcribe.app`. Development: `SONDINE_TRANSCRIBE_BINARY`
 * when set, else the app staged by the last `pnpm build:mac` or
 * `pnpm --filter @sondine/desktop build:transcribe`, else none and only
 * Parakeet dictates.
 */
export function transcribeExecutable(): string | null {
  if (app.isPackaged) {
    return join(
      process.resourcesPath,
      "..",
      "Helpers",
      TRANSCRIBE_APP,
      "Contents",
      "MacOS",
      TRANSCRIBE_WORKER,
    );
  }
  const override = process.env.SONDINE_TRANSCRIBE_BINARY;
  if (override !== undefined && override !== "") return override;
  const staged = join(
    app.getAppPath(),
    "build",
    "stage",
    TRANSCRIBE_APP,
    "Contents",
    "MacOS",
    TRANSCRIBE_WORKER,
  );
  return existsSync(staged) ? staged : null;
}

const DICOW_APP = "Sondine DiCoW.app";
const DICOW_WORKER = "sondine-dicow-worker";

/**
 * DiCoW's worker on whisper.cpp (ADR 067). Packaged: the sandboxed
 * `Sondine DiCoW.app`. Development: `SONDINE_DICOW_BINARY` when set, else the
 * app staged by the last `pnpm build:mac` or `pnpm --filter @sondine/desktop
 * build:dicow`, else none and DiCoW's transcription waits for one.
 */
export function dicowExecutable(): string | null {
  if (app.isPackaged) {
    return join(
      process.resourcesPath,
      "..",
      "Helpers",
      DICOW_APP,
      "Contents",
      "MacOS",
      DICOW_WORKER,
    );
  }
  const override = process.env.SONDINE_DICOW_BINARY;
  if (override !== undefined && override !== "") return override;
  const staged = join(
    app.getAppPath(),
    "build",
    "stage",
    DICOW_APP,
    "Contents",
    "MacOS",
    DICOW_WORKER,
  );
  return existsSync(staged) ? staged : null;
}

const READABLE_APP = "Sondine Readable.app";
const READABLE_TOOL = "sondine-readable";

/**
 * DiCoW's capitals and punctuation (ADR 067). Packaged: the sandboxed
 * `Sondine Readable.app`. Development: `SONDINE_READABLE_BINARY` when set,
 * else the app staged by the last `pnpm build:mac`, else none and DiCoW's
 * text stays as it writes it (`readable missing`).
 */
export function readableExecutable(): string | null {
  if (app.isPackaged) {
    return join(
      process.resourcesPath,
      "..",
      "Helpers",
      READABLE_APP,
      "Contents",
      "MacOS",
      READABLE_TOOL,
    );
  }
  const override = process.env.SONDINE_READABLE_BINARY;
  if (override !== undefined && override !== "") return override;
  const staged = join(
    app.getAppPath(),
    "build",
    "stage",
    READABLE_APP,
    "Contents",
    "MacOS",
    READABLE_TOOL,
  );
  return existsSync(staged) ? staged : null;
}

const LIVE_APP = "Sondine Live.app";
const LIVE_WORKER = "sondine-live";

/**
 * Who is speaking in the near-live text (ADR 068). Packaged: the sandboxed
 * `Sondine Live.app`. Development: `SONDINE_LIVE_BINARY` when set, else the
 * app staged by the last `pnpm build:live` or `pnpm build:mac`, else none and
 * near-live text names no voice.
 */
export function liveExecutable(): string | null {
  if (app.isPackaged) {
    return join(
      process.resourcesPath,
      "..",
      "Helpers",
      LIVE_APP,
      "Contents",
      "MacOS",
      LIVE_WORKER,
    );
  }
  const override = process.env.SONDINE_LIVE_BINARY;
  if (override !== undefined && override !== "") return override;
  const staged = join(
    app.getAppPath(),
    "build",
    "stage",
    LIVE_APP,
    "Contents",
    "MacOS",
    LIVE_WORKER,
  );
  return existsSync(staged) ? staged : null;
}

const TEXT_APP = "Sondine Text.app";
/** Its bundle id: the sandbox gives it `~/Library/Containers/<id>/Data/tmp` for its socket. */
const TEXT_BUNDLE_ID = "app.sondine.text";

/**
 * llama.cpp's server for the daily journal (ADR 028) and the Unix socket it
 * listens on. Packaged: the sandboxed `Sondine Text.app`, its socket in its
 * own container's temporary folder, the one place it may write. Development:
 * `SONDINE_TEXT_SERVER`, else the app staged by the last `pnpm build:mac`,
 * its socket in the user's temporary folder.
 */
export function textServer(home: string): { binary: string; socket: string } | null {
  if (app.isPackaged) {
    return {
      binary: join(
        process.resourcesPath,
        "..",
        "Helpers",
        TEXT_APP,
        "Contents",
        "MacOS",
        "llama-server",
      ),
      socket: join(
        home,
        "Library",
        "Containers",
        TEXT_BUNDLE_ID,
        "Data",
        "tmp",
        "sondine-text.sock",
      ),
    };
  }
  const override = process.env.SONDINE_TEXT_SERVER;
  const staged = join(
    app.getAppPath(),
    "build",
    "stage",
    TEXT_APP,
    "Contents",
    "MacOS",
    "llama-server",
  );
  const binary =
    override !== undefined && override !== "" ? override : existsSync(staged) ? staged : null;
  return binary === null ? null : { binary, socket: join(tmpdir(), "sondine-text-dev.sock") };
}

const VOICE_APP = "Sondine Voice.app";

/**
 * sondine-voice and its WeSpeaker model (architecture §8). Packaged: the
 * sandboxed `Sondine Voice.app`. Development: native/'s release build and
 * native/.models (scripts/fetch-models.sh), when both are there.
 */
export function voiceTool(): { binary: string; model: string } | null {
  if (app.isPackaged) {
    const bundle = join(process.resourcesPath, "..", "Helpers", VOICE_APP, "Contents");
    return {
      binary: join(bundle, "MacOS", "sondine-voice"),
      model: join(bundle, "Resources", "wespeaker_v2.mlmodelc"),
    };
  }
  const native = resolve(app.getAppPath(), "../../native");
  const binary = join(native, ".build", "release", "sondine-voice");
  const model = join(native, ".models", "wespeaker", "wespeaker_v2.mlmodelc");
  return existsSync(binary) && existsSync(model) ? { binary, model } : null;
}

/**
 * sondine-aec, a call's microphone without the far voice (ADR 055).
 * Packaged: `Helpers/sondine-aec`. Development: native/aec's release build,
 * when it is there (native/scripts/build-webrtc-apm.sh, then
 * `swift build -c release --package-path native/aec`).
 */
export function aecTool(): string | null {
  if (app.isPackaged) return join(process.resourcesPath, "..", "Helpers", "sondine-aec");
  const binary = resolve(app.getAppPath(), "../../native/aec/.build/release/sondine-aec");
  return existsSync(binary) ? binary : null;
}

const ANNOTATE_APP = "Sondine Annotate.app";

/**
 * sondine-annotate, the film and ink of an annotation during a call (ADR 065).
 * Packaged: the sandboxed `Sondine Annotate.app`. Development: native/'s
 * release build, when it is there; without it calls are not annotated.
 */
export function annotateTool(): string | null {
  if (app.isPackaged) {
    return join(
      process.resourcesPath,
      "..",
      "Helpers",
      ANNOTATE_APP,
      "Contents",
      "MacOS",
      "sondine-annotate",
    );
  }
  const binary = resolve(app.getAppPath(), "../../native/.build/release/sondine-annotate");
  return existsSync(binary) ? binary : null;
}

const NOTCH_APP = "Sondine Notch.app";

/**
 * sondine-notch, call context beside the notch (ADR 025). Packaged: the
 * sandboxed `Sondine Notch.app`. Development: native/'s release build, when
 * it is there; without it the menu bar alone shows the call.
 */
export function notchTool(): string | null {
  if (app.isPackaged) {
    return join(
      process.resourcesPath,
      "..",
      "Helpers",
      NOTCH_APP,
      "Contents",
      "MacOS",
      "sondine-notch",
    );
  }
  const binary = resolve(app.getAppPath(), "../../native/.build/release/sondine-notch");
  return existsSync(binary) ? binary : null;
}

const DICTATION_APP = "Sondine Dictation.app";

/**
 * sondine-dictation, the dictation key, paste and capsule (ADR 056).
 * Packaged: `Sondine Dictation.app`, hardened but not sandboxed (it posts
 * ⌘V). Development: native/'s release build, when it is there; without it
 * dictation cannot be turned on.
 */
export function dictationTool(): string | null {
  if (app.isPackaged) {
    return join(
      process.resourcesPath,
      "..",
      "Helpers",
      DICTATION_APP,
      "Contents",
      "MacOS",
      "sondine-dictation",
    );
  }
  const binary = resolve(app.getAppPath(), "../../native/.build/release/sondine-dictation");
  return existsSync(binary) ? binary : null;
}

/**
 * sondine-mcp, the relay agents start (ADR 011). Packaged: the signed relay,
 * which reaches only the group container, so none when the data lives
 * elsewhere. Development: native/'s debug build, given the socket path.
 */
export function agentRelay(
  dataInGroupContainer: boolean,
): { path: string; socketArgument: boolean } | null {
  if (app.isPackaged) {
    if (!dataInGroupContainer) return null;
    return {
      path: join(process.resourcesPath, "..", "Helpers", "sondine-mcp"),
      socketArgument: false,
    };
  }
  const debug = resolve(app.getAppPath(), "../../native/.build/debug/sondine-mcp");
  return existsSync(debug) ? { path: debug, socketArgument: true } : null;
}

/** Writes the fake Codex's launcher in `directory`: Electron as Node, the fake as Codex. */
export function writeFakeCodexLauncher(directory: string): string {
  const fake = resolve(app.getAppPath(), "../../packages/engines/test/fake-claude.ts");
  const launcher = join(directory, "fake-codex");
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    launcher,
    `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 FAKE_CLAUDE_FLAVOR=codex exec "${process.execPath}" "${fake}" "$@"\n`,
    { mode: 0o755 },
  );
  return launcher;
}

/**
 * sondine-browser, the native messaging host browsers start for Sondine's
 * extension (ADR 023). Packaged: the signed relay, which reaches only the
 * group container. Development: native/'s debug build, given the socket by a
 * wrapper script core writes.
 */
export function browserRelay(
  dataInGroupContainer: boolean,
): { path: string; socketArgument: boolean } | null {
  if (app.isPackaged) {
    if (!dataInGroupContainer) return null;
    return {
      path: join(process.resourcesPath, "..", "Helpers", "sondine-browser"),
      socketArgument: false,
    };
  }
  const debug = resolve(app.getAppPath(), "../../native/.build/debug/sondine-browser");
  return existsSync(debug) ? { path: debug, socketArgument: true } : null;
}

/**
 * sondine-lan, the relay paired phones reach (ADR 008), which core starts.
 * Packaged: the signed relay, which reaches only the group container, so
 * none when the data lives elsewhere. Development: native/'s debug build,
 * which also accepts loopback peers.
 */
export function phoneRelay(
  dataInGroupContainer: boolean,
): { path: string; loopback: boolean } | null {
  if (app.isPackaged) {
    const packaged = join(process.resourcesPath, "..", "Helpers", "sondine-lan");
    return dataInGroupContainer && existsSync(packaged)
      ? { path: packaged, loopback: false }
      : null;
  }
  const debug = resolve(app.getAppPath(), "../../native/.build/debug/sondine-lan");
  return existsSync(debug) ? { path: debug, loopback: true } : null;
}

/** The unpacked browser extension this build carries (ADR 023). */
export function browserExtension(): string | null {
  const folder = app.isPackaged
    ? join(process.resourcesPath, "browser-extension")
    : resolve(app.getAppPath(), "../browser-extension/dist/chrome-mv3");
  return existsSync(join(folder, "manifest.json")) ? folder : null;
}

/**
 * The Silero model bundled with a packaged app. The sandboxed helper cannot read
 * the bundle, so main copies it to the models folder (models-directory.ts);
 * development lets the helper find native/.models.
 */
export function bundledVadModel(): string | null {
  if (!app.isPackaged) return null;
  const model = join(process.resourcesPath, "models", "silero-vad", "silero_vad.onnx");
  return existsSync(model) ? model : null;
}

/** The protocol fake that `electron-vite dev` builds next to main (SONDINE_FAKE_HELPER=1). */
export function fakeHelperScript(): string | null {
  if (app.isPackaged) return null;
  const script = join(import.meta.dirname, "fake-helper.js");
  return existsSync(script) ? script : null;
}

export function migrationsDirectory(): string {
  return app.isPackaged
    ? join(process.resourcesPath, "drizzle")
    : resolve(app.getAppPath(), "../../packages/db/drizzle");
}

export function trayIconDirectory(): string {
  return join(app.getAppPath(), "resources", "tray");
}

/** out/renderer, next to out/main. */
export function rendererDirectory(): string {
  return join(import.meta.dirname, "..", "renderer");
}

export function preloadScript(): string {
  return join(import.meta.dirname, "..", "preload", "index.cjs");
}
