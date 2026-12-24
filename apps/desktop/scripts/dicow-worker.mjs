// Sondine DiCoW.app (ADR 067): whisper.cpp built from source with Sondine's
// patch, and Sondine's own worker (native/dicow-worker) linked against it,
// staged as build/stage/Sondine DiCoW.app, as transcribe-worker.mjs stages
// Sondine Transcribe.app:
//   1. the pinned revision of whisper.cpp (DICOW_NATIVE_RUNTIME), fetched once
//      into the build cache with git and checked (HEAD, every notice by its
//      sha256), its tracked files put back as they are at the revision, then
//      the patch (checked by its sha256) applied,
//   2. its static libraries, Release, Metal, with the Metal kernels compiled
//      ahead into default.metallib (no source compiled at each start),
//   3. the worker, native/dicow-worker's turns and native/worker-common,
//      linked against them and system frameworks only (clang),
//   4. the bundle: Info.plist, the worker as its executable, the metallib and
//      the license under Contents/Resources.
// A separate app from Sondine Transcribe: whisper.cpp and transcribe.cpp
// carry two versions of ggml, whose symbols and default.metallib collide.
// build-mac.mjs calls stageDicowApp() and signs the app. Run alone
// (`pnpm --filter @sondine/desktop build:dicow`), it stages and signs the
// app for development (SONDINE_SIGN_IDENTITY, ad hoc without the
// certificate). `--test` builds and runs the worker's own test instead
// (native/dicow-worker/dicow-turns-test.c, no whisper.cpp, no model).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DICOW_NATIVE_RUNTIME } from "../../../packages/engines/src/dicow-native/runtime.ts";
import { defaultBuildCache, workerCommon } from "./transcribe-worker.mjs";

const app = fileURLToPath(new URL("..", import.meta.url));
const workerDir = fileURLToPath(new URL("../../../native/dicow-worker", import.meta.url));
const fixtures = fileURLToPath(
  new URL("../../../packages/engines/src/dicow-native/fixtures", import.meta.url),
);
export const DICOW_APP = "Sondine DiCoW.app";
/** As in Package.swift and every helper's LSMinimumSystemVersion. */
const MACOS_MIN = "27.0";
const METALLIB = "default.metallib";
const WARNINGS = ["-Wall", "-Wextra", "-Werror"];

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const run = (command, args, cwd) => {
  console.log(`$ ${command} ${args.join(" ")}`);
  execFileSync(command, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined, GIT_TERMINAL_PROMPT: "0" },
  });
};
const read = (command, args, cwd) =>
  execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** The patch, checked: the one the runtime names, byte for byte. */
function patchFile() {
  const path = join(workerDir, DICOW_NATIVE_RUNTIME.patch.path);
  if (sha256(readFileSync(path)) !== DICOW_NATIVE_RUNTIME.patch.sha256) {
    throw new Error(`${path} is not the patch DICOW_NATIVE_RUNTIME names; update its sha256`);
  }
  return path;
}

/**
 * The checkout at the pinned revision, fetched once, with the patch applied.
 * Build time only: the app has no network. Tracked files are put back as the
 * revision has them before each apply, so an interrupted build leaves
 * nothing behind; untracked files are the build's own business.
 */
function checkout(cache) {
  const { repository, revision } = DICOW_NATIVE_RUNTIME;
  const dir = join(cache, "whisper.cpp", revision, "src");
  if (!existsSync(join(dir, ".git"))) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    run("git", ["init", "--quiet"], dir);
    run("git", ["remote", "add", "origin", repository], dir);
    run("git", ["fetch", "--quiet", "--depth", "1", "origin", revision], dir);
    run("git", ["checkout", "--quiet", "--detach", "FETCH_HEAD"], dir);
  }
  const head = read("git", ["rev-parse", "HEAD"], dir);
  if (head !== revision) throw new Error(`${dir} is at ${head}, not ${revision}`);
  run("git", ["checkout", "--quiet", "--", "."], dir);
  for (const notice of DICOW_NATIVE_RUNTIME.notices) {
    if (sha256(readFileSync(join(dir, notice.path))) !== notice.sha256) {
      throw new Error(`${notice.path} at ${revision} is not the pinned one`);
    }
  }
  run("git", ["apply", "--whitespace=nowarn", patchFile()], dir);
  return dir;
}

function checkMetalToolchain() {
  try {
    read("xcrun", ["-sdk", "macosx", "-f", "metal"]);
  } catch {
    throw new Error(
      "The Metal toolchain is missing: `xcodebuild -downloadComponent MetalToolchain` installs it.",
    );
  }
}

/** whisper.cpp's static libraries and metallib, built (or brought up to date) in the cache. */
function buildLibraries(source, cache) {
  const build = join(cache, "whisper.cpp", DICOW_NATIVE_RUNTIME.revision, "build");
  run("cmake", [
    "-S",
    source,
    "-B",
    build,
    "-DCMAKE_BUILD_TYPE=Release",
    `-DCMAKE_OSX_DEPLOYMENT_TARGET=${MACOS_MIN}`,
    "-DBUILD_SHARED_LIBS=OFF",
    "-DWHISPER_BUILD_TESTS=OFF",
    "-DWHISPER_BUILD_EXAMPLES=OFF",
    "-DWHISPER_BUILD_SERVER=OFF",
    "-DWHISPER_CURL=OFF",
    "-DGGML_METAL=ON",
    "-DGGML_METAL_EMBED_LIBRARY=OFF",
    "-DGGML_OPENMP=OFF",
    // Apple silicon's baseline (clang's apple-m1), not this Mac's own CPU.
    "-DGGML_NATIVE=OFF",
  ]);
  run("cmake", ["--build", build, "--config", "Release", "--parallel"]);
  return build;
}

/** The static libraries the worker links, in link order; BLAS where ggml built it (Accelerate). */
function libraries(build) {
  const blas = join(build, "ggml", "src", "ggml-blas", "libggml-blas.a");
  return [
    join(build, "src", "libwhisper.a"),
    join(build, "ggml", "src", "libggml.a"),
    join(build, "ggml", "src", "libggml-cpu.a"),
    join(build, "ggml", "src", "ggml-metal", "libggml-metal.a"),
    ...(existsSync(blas) ? [blas] : []),
    join(build, "ggml", "src", "libggml-base.a"),
  ];
}

/** C sources compiled as C17 into `out`; their objects. */
function compileC(sources, includes, out) {
  return sources.map((source) => {
    const object = join(out, `${source.split("/").at(-1)}.o`);
    run("clang", [
      "-std=c17",
      "-O2",
      ...WARNINGS,
      `-mmacosx-version-min=${MACOS_MIN}`,
      ...includes.flatMap((dir) => ["-I", dir]),
      "-c",
      source,
      "-o",
      object,
    ]);
    return object;
  });
}

/** The worker, linked against the static libraries; system frameworks and libz only. */
function linkWorker(source, build) {
  const out = join(build, "sondine-worker");
  mkdirSync(out, { recursive: true });
  const includes = [workerCommon, workerDir];
  const objects = compileC(
    [
      join(workerCommon, "worker-io.c"),
      join(workerDir, "dicow-turns.c"),
      join(workerDir, "dicow-words.c"),
    ],
    includes,
    out,
  );
  const output = join(out, DICOW_NATIVE_RUNTIME.executable);
  run("clang++", [
    "-std=c++17",
    "-O2",
    ...WARNINGS,
    `-mmacosx-version-min=${MACOS_MIN}`,
    `-DWHISPER_SOURCE_REVISION="${DICOW_NATIVE_RUNTIME.revision}"`,
    `-DDICOW_PATCH_SHA256="${DICOW_NATIVE_RUNTIME.patch.sha256}"`,
    ...[...includes, join(source, "include"), join(source, "ggml", "include")].flatMap((dir) => [
      "-I",
      dir,
    ]),
    join(workerDir, "sondine-dicow-worker.cpp"),
    ...objects,
    ...libraries(build),
    // The patch's loop guard measures gzip ratios with the system's zlib.
    "-lz",
    ...["Accelerate", "CoreFoundation", "Foundation", "Metal", "MetalKit"].flatMap((name) => [
      "-framework",
      name,
    ]),
    "-o",
    output,
  ]);
  return output;
}

const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>CFBundleIdentifier</key>
    <string>app.sondine.dicow</string>
    <key>CFBundleName</key>
    <string>Sondine DiCoW</string>
    <key>CFBundleExecutable</key>
    <string>${DICOW_NATIVE_RUNTIME.executable}</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleInfoDictionaryVersion</key>
    <string>6.0</string>
    <key>CFBundleShortVersionString</key>
    <string>${DICOW_NATIVE_RUNTIME.version}</string>
    <key>CFBundleVersion</key>
    <string>${DICOW_NATIVE_RUNTIME.version}</string>
    <key>LSMinimumSystemVersion</key>
    <string>${MACOS_MIN}</string>
    <key>LSUIElement</key>
    <true/>
    <key>NSHumanReadableCopyright</key>
    <string>whisper.cpp ${DICOW_NATIVE_RUNTIME.version} and ggml, ${DICOW_NATIVE_RUNTIME.license} License (Resources/LICENSE.txt), with Sondine's patch</string>
  </dict>
</plist>
`;

/**
 * Builds the worker and stages `<stage>Sondine DiCoW.app`, unsigned.
 * Sondine Speech.app's reason holds here too: App Sandbox refuses a bare
 * command-line tool, so the worker runs as a minimal app's executable.
 */
export function stageDicowApp({ stage, cache }) {
  checkMetalToolchain();
  const source = checkout(cache);
  const build = buildLibraries(source, cache);
  const worker = linkWorker(source, build);
  const bundle = join(stage, DICOW_APP);
  rmSync(bundle, { recursive: true, force: true });
  mkdirSync(join(bundle, "Contents", "MacOS"), { recursive: true });
  const executable = join(bundle, "Contents", "MacOS", DICOW_NATIVE_RUNTIME.executable);
  copyFileSync(worker, executable);
  chmodSync(executable, 0o755);
  writeFileSync(join(bundle, "Contents", "Info.plist"), infoPlist);
  const resources = join(bundle, "Contents", "Resources");
  mkdirSync(resources, { recursive: true });
  // ggml looks for its kernels in the main bundle's Resources first.
  const metallib = join(build, "bin", METALLIB);
  if (!existsSync(metallib))
    throw new Error(`${metallib} is missing: the Metal kernels did not build`);
  copyFileSync(metallib, join(resources, METALLIB));
  for (const notice of DICOW_NATIVE_RUNTIME.notices) {
    const to = join(resources, notice.file);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(source, notice.path), to);
  }
  return bundle;
}

/** The worker's own test: the turns', the language's and the words' fixtures and the STNO masks, no model. */
export function testDicowWorker() {
  const out = mkdtempSync(join(tmpdir(), "sondine-dicow-test-"));
  try {
    const objects = compileC(
      [
        join(workerCommon, "worker-io.c"),
        join(workerDir, "dicow-turns.c"),
        join(workerDir, "dicow-words.c"),
        join(workerDir, "dicow-turns-test.c"),
      ],
      [workerCommon, workerDir],
      out,
    );
    const binary = join(out, "dicow-turns-test");
    run("clang", [`-mmacosx-version-min=${MACOS_MIN}`, ...objects, "-lm", "-o", binary]);
    run(binary, [
      join(fixtures, "transcribe-turns.jsonl"),
      join(fixtures, "transcribe-turns-invalid.jsonl"),
      join(fixtures, "language.tsv"),
      join(fixtures, "language-windows.tsv"),
      join(fixtures, "transcribe-words.jsonl"),
      join(fixtures, "transcribe-words-invalid.jsonl"),
      join(fixtures, "words-listed.tsv"),
    ]);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--test")) {
    testDicowWorker();
  } else {
    // Development: stage and sign it where main looks for it.
    const { signingIdentity, utf8TextEncoding } = await import("./signing.mjs");
    const bundle = stageDicowApp({
      stage: join(app, "build", "stage"),
      cache: defaultBuildCache(),
    });
    const identity = signingIdentity() ?? { sign: "-" };
    execFileSync(
      "codesign",
      [
        "--force",
        "--options",
        "runtime",
        "--timestamp=none",
        "--entitlements",
        join(app, "build", "entitlements.dicow.plist"),
        "--sign",
        identity.sign,
        bundle,
      ],
      { stdio: "inherit", env: { ...process.env, __CF_USER_TEXT_ENCODING: utf8TextEncoding } },
    );
    console.log(`staged ${bundle}`);
  }
}
