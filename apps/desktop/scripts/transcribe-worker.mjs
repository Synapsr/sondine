// Sondine Transcribe.app (ADR 056 "The engines"): transcribe.cpp built from
// source and Sondine's own worker (native/transcribe-worker) linked against
// it, staged as build/stage/Sondine Transcribe.app:
//   1. the pinned revision of transcribe.cpp (TRANSCRIBE_CPP_RUNTIME), fetched
//      once into the build cache with git and checked (HEAD, a clean tree,
//      every notice by its sha256),
//   2. its static libraries, Release, Metal, with the Metal kernels compiled
//      ahead into default.metallib (and ggml-tensor.metallib): loading them
//      from source costs 20 s at each start (cmake, Xcode's Metal toolchain),
//   3. the worker and native/worker-common, linked against them and system
//      frameworks only (clang),
//   4. the bundle: Info.plist, the worker as its executable, the metallibs
//      and the licenses under Contents/Resources.
// build-mac.mjs calls stageTranscribeApp() and signs the app. Run alone
// (`pnpm --filter @sondine/desktop build:transcribe`), it stages and signs
// the app for development (SONDINE_SIGN_IDENTITY, ad hoc without the
// certificate), where main's transcribeExecutable() finds it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TRANSCRIBE_CPP_RUNTIME } from "../../../packages/engines/src/transcribe-cpp/runtime.ts";

const app = fileURLToPath(new URL("..", import.meta.url));
const workerSource = fileURLToPath(
  new URL("../../../native/transcribe-worker/sondine-transcribe-worker.c", import.meta.url),
);
/** The protocol code Sondine's workers share (native/worker-common). */
export const workerCommon = fileURLToPath(
  new URL("../../../native/worker-common", import.meta.url),
);
export const TRANSCRIBE_APP = "Sondine Transcribe.app";
/** As in Package.swift and every helper's LSMinimumSystemVersion. */
const MACOS_MIN = "27.0";
const METALLIBS = ["default.metallib", "ggml-tensor.metallib"];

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

/** The checkout at the pinned revision, fetched once. Build time only: the app has no network. */
function checkout(cache) {
  const { repository, revision } = TRANSCRIBE_CPP_RUNTIME;
  const dir = join(cache, "transcribe.cpp", revision, "src");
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
  // Untracked files are the build's own business; a changed tracked file is not.
  if (read("git", ["status", "--porcelain", "--untracked-files=no"], dir) !== "") {
    throw new Error(`${dir} has local changes; delete it to fetch ${revision} again`);
  }
  for (const notice of TRANSCRIBE_CPP_RUNTIME.notices) {
    if (sha256(readFileSync(join(dir, notice.path))) !== notice.sha256) {
      throw new Error(`${notice.path} at ${revision} is not the pinned one`);
    }
  }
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

/** transcribe.cpp's static libraries and metallibs, built (or brought up to date) in the cache. */
function buildLibraries(source, cache) {
  const build = join(cache, "transcribe.cpp", TRANSCRIBE_CPP_RUNTIME.revision, "build");
  run("cmake", [
    "-S",
    source,
    "-B",
    build,
    "-DCMAKE_BUILD_TYPE=Release",
    `-DCMAKE_OSX_DEPLOYMENT_TARGET=${MACOS_MIN}`,
    "-DTRANSCRIBE_BUILD_SHARED=OFF",
    "-DTRANSCRIBE_BUILD_TESTS=OFF",
    "-DTRANSCRIBE_BUILD_EXAMPLES=OFF",
    "-DTRANSCRIBE_BUILD_TOOLS=OFF",
    "-DTRANSCRIBE_USE_OPENMP=OFF",
    "-DTRANSCRIBE_METAL=ON",
    "-DGGML_METAL_EMBED_LIBRARY=OFF",
    // Apple silicon's baseline (clang's apple-m1), not this Mac's own CPU.
    "-DGGML_NATIVE=OFF",
  ]);
  run("cmake", ["--build", build, "--config", "Release", "--parallel"]);
  addConvToTensorLibrary(source, build);
  return build;
}

/**
 * ggml 1.1 (transcribe.cpp 0.6.0) runs conv_2d through the tensor API where
 * the GPU has it (M5): `kernel_conv_2d_mm_tensor_*`, in conv.metal under
 * GGML_METAL_HAS_TENSOR. With the kernels compiled ahead, ggml's CMake puts
 * only mul_mm_tensor.metal and fa_tensor.metal in ggml-tensor.metallib, so
 * the first conv_2d (Nemotron Streaming's subsampling) finds no kernel and
 * the worker aborts. conv.metal is compiled again as those two are and linked
 * beside them; ggml then takes every conv kernel from ggml-tensor.metallib.
 * Run after each build, as the library's own rule may have relinked it. From
 * the source tree: once default.metallib is linked, ggml's rule deletes the
 * kernels and headers it copied into bin/, so a cold build has none there.
 */
function addConvToTensorLibrary(source, build) {
  const bin = join(build, "bin");
  const metal = join(source, "ggml", "src", "ggml-metal");
  const air = (name) => join(bin, `${name}_tensor.air`);
  run("xcrun", [
    "-sdk",
    "macosx",
    "metal",
    "-O3",
    "-mtargetos=macos26.0",
    "-DGGML_METAL_HAS_TENSOR",
    "-DGGML_METAL_HAS_BF16",
    "-I",
    metal,
    "-I",
    join(metal, "kernels"),
    "-c",
    join(metal, "kernels", "conv.metal"),
    "-o",
    air("conv"),
  ]);
  run("xcrun", [
    "-sdk",
    "macosx",
    "metallib",
    air("mul_mm_tensor"),
    air("fa_tensor"),
    air("conv"),
    "-o",
    join(bin, "ggml-tensor.metallib"),
  ]);
}

/** The worker, linked against the static libraries; system frameworks only. */
function linkWorker(source, build) {
  const output = join(build, "bin", TRANSCRIBE_CPP_RUNTIME.executable);
  run("clang", [
    "-std=c17",
    "-O2",
    "-Wall",
    "-Wextra",
    "-Werror",
    `-mmacosx-version-min=${MACOS_MIN}`,
    `-DTRANSCRIBE_SOURCE_REVISION="${TRANSCRIBE_CPP_RUNTIME.revision}"`,
    "-I",
    join(source, "include"),
    "-I",
    workerCommon,
    workerSource,
    join(workerCommon, "worker-io.c"),
    join(build, "src", "libtranscribe.a"),
    join(build, "ggml", "src", "libggml.a"),
    join(build, "ggml", "src", "libggml-cpu.a"),
    join(build, "ggml", "src", "ggml-metal", "libggml-metal.a"),
    join(build, "ggml", "src", "libggml-base.a"),
    "-lc++",
    "-lm",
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
    <string>app.sondine.transcribe</string>
    <key>CFBundleName</key>
    <string>Sondine Transcribe</string>
    <key>CFBundleExecutable</key>
    <string>${TRANSCRIBE_CPP_RUNTIME.executable}</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleInfoDictionaryVersion</key>
    <string>6.0</string>
    <key>CFBundleShortVersionString</key>
    <string>${TRANSCRIBE_CPP_RUNTIME.version}</string>
    <key>CFBundleVersion</key>
    <string>${TRANSCRIBE_CPP_RUNTIME.version}</string>
    <key>LSMinimumSystemVersion</key>
    <string>${MACOS_MIN}</string>
    <key>LSUIElement</key>
    <true/>
    <key>NSHumanReadableCopyright</key>
    <string>transcribe.cpp ${TRANSCRIBE_CPP_RUNTIME.version} and ggml, ${TRANSCRIBE_CPP_RUNTIME.license} License (Resources/LICENSE.txt, Resources/third-party-notices)</string>
  </dict>
</plist>
`;

/**
 * Builds the worker and stages `<stage>Sondine Transcribe.app`, unsigned.
 * Sondine Speech.app's reason holds here too: App Sandbox refuses a bare
 * command-line tool, so the worker runs as a minimal app's executable.
 */
export function stageTranscribeApp({ stage, cache }) {
  checkMetalToolchain();
  const source = checkout(cache);
  const build = buildLibraries(source, cache);
  const worker = linkWorker(source, build);
  const bundle = join(stage, TRANSCRIBE_APP);
  rmSync(bundle, { recursive: true, force: true });
  mkdirSync(join(bundle, "Contents", "MacOS"), { recursive: true });
  const executable = join(bundle, "Contents", "MacOS", TRANSCRIBE_CPP_RUNTIME.executable);
  copyFileSync(worker, executable);
  chmodSync(executable, 0o755);
  writeFileSync(join(bundle, "Contents", "Info.plist"), infoPlist);
  const resources = join(bundle, "Contents", "Resources");
  // ggml looks for its kernels in the main bundle's Resources first.
  for (const name of METALLIBS) {
    const from = join(build, "bin", name);
    if (!existsSync(from)) throw new Error(`${from} is missing: the Metal kernels did not build`);
    mkdirSync(resources, { recursive: true });
    copyFileSync(from, join(resources, name));
  }
  for (const notice of TRANSCRIBE_CPP_RUNTIME.notices) {
    const to = join(resources, notice.file);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(source, notice.path), to);
  }
  return bundle;
}

export const defaultBuildCache = () =>
  process.env.SONDINE_BUILD_CACHE ?? join(homedir(), "Library", "Caches", "Sondine", "build");

// Development: stage and sign it where main looks for it.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { signingIdentity, utf8TextEncoding } = await import("./signing.mjs");
  const bundle = stageTranscribeApp({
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
      join(app, "build", "entitlements.transcribe.plist"),
      "--sign",
      identity.sign,
      bundle,
    ],
    { stdio: "inherit", env: { ...process.env, __CF_USER_TEXT_ENCODING: utf8TextEncoding } },
  );
  console.log(`staged ${bundle}`);
}
