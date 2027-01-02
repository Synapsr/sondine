// speech.cpp's pinned release archive (ADR 016): downloaded once into the
// build cache and checked, then read file by file, each by its own sha256.
// Sondine Speech.app takes its executable (build-mac.mjs), Sondine Live.app
// its library (live-worker.mjs).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { SPEECH_CPP_RUNTIME } from "../../../packages/engines/src/speech-cpp/runtime.ts";

const notices = fileURLToPath(new URL("../build/speech/", import.meta.url));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** The pinned speech.cpp archive, from the cache or downloaded once and checked. */
export async function speechArchive(cache) {
  const { archive } = SPEECH_CPP_RUNTIME;
  const path = join(cache, "speech.cpp", basename(new URL(archive.url).pathname));
  if (existsSync(path) && sha256(readFileSync(path)) === archive.sha256) return path;
  mkdirSync(dirname(path), { recursive: true });
  console.log(`downloading ${archive.url}`);
  const response = await fetch(archive.url);
  if (!response.ok || response.body === null) {
    throw new Error(`${archive.url}: HTTP ${response.status}`);
  }
  const partial = `${path}.partial`;
  await pipeline(Readable.fromWeb(response.body), createWriteStream(partial));
  const bytes = readFileSync(partial);
  if (bytes.byteLength !== archive.sizeBytes || sha256(bytes) !== archive.sha256) {
    rmSync(partial, { force: true });
    throw new Error(`${archive.url} does not match its pinned size and sha256`);
  }
  renameSync(partial, path);
  return path;
}

/** One file of the archive, checked against its pinned sha256. */
export function speechFile(archive, { name, sha256: expected }) {
  const bytes = execFileSync("unzip", ["-p", archive, name], { maxBuffer: 256 * 1024 * 1024 });
  if (sha256(bytes) !== expected) throw new Error(`${name} in ${archive} is not the pinned one`);
  return bytes;
}

/** speech.cpp's license and its third parties', into an app's Resources. */
export function copySpeechNotices(resources) {
  for (const notice of SPEECH_CPP_RUNTIME.notices) {
    const from = join(notices, notice.file);
    if (sha256(readFileSync(from)) !== notice.sha256) {
      throw new Error(`${from} differs from ${notice.source}`);
    }
    const to = join(resources, notice.file);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
}
