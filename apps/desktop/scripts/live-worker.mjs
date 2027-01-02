// Sondine Live.app (ADR 068): Sondine's own worker for who is speaking, live
// (native/live-worker), on speech.cpp's library from the archive Sondine
// Speech.app already takes its executable from (speech-archive.mjs, every
// file by its sha256). Staged as build/stage/Sondine Live.app:
//   Contents/MacOS/sondine-live, Contents/Frameworks/libspeech.3.dylib, and
//   speech.cpp's licenses under Contents/Resources.
// build-mac.mjs calls stageLiveApp() then signLiveApp(). Run alone (`pnpm
// --filter @sondine/desktop build:live`), it stages and signs the app for
// development (SONDINE_SIGN_IDENTITY, ad hoc without the certificate).
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LIVE_RUNTIME } from "../../../packages/engines/src/live-voices/runtime.ts";
import { SPEECH_CPP_RUNTIME } from "../../../packages/engines/src/speech-cpp/runtime.ts";
import { copySpeechNotices, speechArchive, speechFile } from "./speech-archive.mjs";
import { defaultBuildCache, workerCommon } from "./transcribe-worker.mjs";

const app = fileURLToPath(new URL("..", import.meta.url));
const source = fileURLToPath(
  new URL("../../../native/live-worker/sondine-live-worker.cpp", import.meta.url),
);
/** As in Package.swift and every helper's LSMinimumSystemVersion. */
const MACOS_MIN = "27.0";
const WARNINGS = ["-Wall", "-Wextra", "-Werror"];

const run = (command, args) => {
  console.log(`$ ${command} ${args.join(" ")}`);
  execFileSync(command, args, { stdio: "inherit" });
};

const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>CFBundleIdentifier</key>
    <string>${LIVE_RUNTIME.identifier}</string>
    <key>CFBundleName</key>
    <string>Sondine Live</string>
    <key>CFBundleExecutable</key>
    <string>${LIVE_RUNTIME.executable}</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleInfoDictionaryVersion</key>
    <string>6.0</string>
    <key>CFBundleShortVersionString</key>
    <string>${SPEECH_CPP_RUNTIME.version}</string>
    <key>CFBundleVersion</key>
    <string>${SPEECH_CPP_RUNTIME.version}</string>
    <key>LSMinimumSystemVersion</key>
    <string>${MACOS_MIN}</string>
    <key>LSUIElement</key>
    <true/>
    <key>NSHumanReadableCopyright</key>
    <string>speech.cpp ${SPEECH_CPP_RUNTIME.version}, ${SPEECH_CPP_RUNTIME.license} License (Resources/LICENSE.txt)</string>
  </dict>
</plist>
`;

/** Builds the worker and stages `<stage>Sondine Live.app`, unsigned. */
export async function stageLiveApp({ stage, cache }) {
  const archive = await speechArchive(cache);
  const { library, header } = SPEECH_CPP_RUNTIME;
  const bundle = join(stage, LIVE_RUNTIME.app);
  rmSync(bundle, { recursive: true, force: true });
  const contents = join(bundle, "Contents");
  for (const dir of ["MacOS", "Frameworks"]) mkdirSync(join(contents, dir), { recursive: true });
  const linked = join(contents, "Frameworks", library.name);
  writeFileSync(linked, speechFile(archive, library));
  chmodSync(linked, 0o755);

  const work = mkdtempSync(join(tmpdir(), "sondine-live-"));
  try {
    writeFileSync(join(work, header.name), speechFile(archive, header));
    const io = join(work, "worker-io.o");
    const target = `-mmacosx-version-min=${MACOS_MIN}`;
    run("clang", [
      "-std=c17",
      "-O2",
      ...WARNINGS,
      target,
      "-c",
      join(workerCommon, "worker-io.c"),
      "-o",
      io,
    ]);
    run("clang++", [
      "-std=c++17",
      "-O2",
      ...WARNINGS,
      target,
      `-DSPEECH_SOURCE_REVISION="${SPEECH_CPP_RUNTIME.revision}"`,
      "-I",
      workerCommon,
      "-I",
      work,
      source,
      io,
      linked,
      "-Wl,-rpath,@executable_path/../Frameworks",
      "-o",
      join(contents, "MacOS", LIVE_RUNTIME.executable),
    ]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  writeFileSync(join(contents, "Info.plist"), infoPlist);
  copySpeechNotices(join(contents, "Resources"));
  return bundle;
}

/**
 * The library first, as itself, then the app: its seal covers it. Under the
 * hardened runtime macOS loads a library only from the executable's own team,
 * and an ad hoc signature has none: a development app signed so leaves the
 * hardened runtime out (`hardened: false`), or it would not start.
 */
export function signLiveApp(bundle, { sign, timestamp, run: sh, hardened = true }) {
  const options = ["--force", ...(hardened ? ["--options", "runtime"] : []), timestamp];
  const library = join(bundle, "Contents", "Frameworks", SPEECH_CPP_RUNTIME.library.name);
  sh("codesign", [...options, "--sign", sign, library]);
  sh("codesign", [
    ...options,
    "--entitlements",
    join(app, "build", "entitlements.live.plist"),
    "--sign",
    sign,
    bundle,
  ]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { signingIdentity, utf8TextEncoding } = await import("./signing.mjs");
  const bundle = await stageLiveApp({
    stage: join(app, "build", "stage"),
    cache: defaultBuildCache(),
  });
  const identity = signingIdentity() ?? { sign: "-", adHoc: true };
  process.env.__CF_USER_TEXT_ENCODING = utf8TextEncoding;
  signLiveApp(bundle, {
    sign: identity.sign,
    timestamp: "--timestamp=none",
    run,
    hardened: !identity.adHoc,
  });
  console.log(`staged ${bundle}`);
}
