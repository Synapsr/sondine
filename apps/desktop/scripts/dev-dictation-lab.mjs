// `pnpm dev:dictation-lab`: Sondine's own dictation (ADR 056) to try, on a
// development app that keeps nothing of the user's. Its folder,
// `~/.sondine-lab-dictation` or SONDINE_DICTATION_LAB_ROOT, holds its data and
// a home of its own. Listening starts paused, as on a fresh install, so the
// lab never listens beside the user's Sondine: a dictation goes the « during a
// pause » way (nothing kept). The real helper and `sondine-dictation` run, so
// macOS asks for the microphone and Accessibility for the development app
// (« Electron »).
//
//   pnpm --filter @sondine/desktop dev:dictation-lab [--fresh]
//
// Models are never downloaded by this script. The lab's home sees, read only:
// - `~/Library/Application Support/hex/models`, so Settings offers « Reprendre
//   de Hex » for the files Hex keeps (the import clones them, `cp -c`);
// - the Parakeet file of the user's Sondine, where the Hugging Face cache would
//   hold it, so Settings offers its import (a clone too).
// SONDINE_SPEECH_BINARY and SONDINE_TRANSCRIBE_BINARY name the workers when
// the build has not staged them. SONDINE_LAB_DEBUG_PORT opens DevTools' port.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync, symlinkSync, lstatSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const desktop = resolve(import.meta.dirname, "..");
const native = resolve(desktop, "../../native");
const realHome = homedir();
const root = process.env.SONDINE_DICTATION_LAB_ROOT ?? join(realHome, ".sondine-lab-dictation");
const home = join(root, "home");
const run = (command, args, cwd) => {
  const { status } = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (status !== 0) process.exit(status ?? 1);
};

if (process.argv.includes("--fresh")) rmSync(root, { recursive: true, force: true });
for (const dir of ["data", "home"]) mkdirSync(join(root, dir), { recursive: true });

/** A read-only view of one of the user's paths in the lab's home: a link, never a copy. */
const see = (target, link) => {
  if (!existsSync(target)) return;
  try {
    lstatSync(link);
    return;
  } catch {
    // Not there yet.
  }
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(target, link);
};
const support = (base) => join(base, "Library", "Application Support");
see(join(support(realHome), "hex", "models"), join(support(home), "hex", "models"));
see(
  join(support(realHome), "Sondine", "models", "parakeet-tdt-0.6b-v3-f16", "b7ed82d", "model.gguf"),
  join(
    home,
    ".cache/huggingface/hub/models--sakasegawa--parakeet-tdt-0.6b-v3-GGUF/snapshots",
    "b7ed82dbfba6e63da0ef9cf5104f5fc67da44414/parakeet-tdt-0.6B-v3-F16.gguf",
  ),
);

run("swift", ["build", "-c", "release", "--product", "sondine-audio"], native);
run("swift", ["build", "-c", "release", "--product", "sondine-dictation"], native);
run(process.execPath, ["scripts/compile-messages.mjs"], desktop);

// Electron responsible for itself (scripts/lab-disclaim.c): started by launchd
// through Localify, the lab's microphone would otherwise be credited to the
// job's first process, which macOS never asks about: silence, and no prompt.
const disclaimSource = join(desktop, "scripts", "lab-disclaim.c");
const disclaim = join(root, "bin", "lab-disclaim");
if (!existsSync(disclaim) || statSync(disclaim).mtimeMs < statSync(disclaimSource).mtimeMs) {
  mkdirSync(dirname(disclaim), { recursive: true });
  run("cc", ["-O2", "-o", disclaim, disclaimSource], desktop);
}
const electron = createRequire(join(desktop, "package.json"))("electron");

const env = {
  ...process.env,
  HOME: home,
  SONDINE_DATA_DIR: join(root, "data"),
  SONDINE_DEV_NO_BROWSER: "1",
  SONDINE_OPEN_PATH: "/settings/dictation",
  SONDINE_LAB_LABEL: "Test dictée",
  ELECTRON_EXEC_PATH: disclaim,
  SONDINE_LAB_ELECTRON: electron,
  VITE_SONDINE_NO_EDITOR: "1",
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.SONDINE_HELPER_HAL;
delete env.SONDINE_FAKE_HELPER;
const debugPort = process.env.SONDINE_LAB_DEBUG_PORT;
const app = spawn(
  join(desktop, "node_modules/.bin/electron-vite"),
  ["dev", ...(debugPort === undefined ? [] : ["--remoteDebuggingPort", debugPort])],
  { cwd: desktop, env, stdio: "inherit" },
);
console.log(`[dev-dictation-lab] ${root}, pid ${process.pid}`);

// The first run counts as done, so the window opens on Settings ▸ Dictée:
// listening stays paused (a fresh install's pause, `capture.paused`), and the
// first run would start it at its end. Only the lab's own database is touched.
const database = join(root, "data", "sondine.db");
const firstRunDone = setInterval(() => {
  try {
    const changed = execFileSync("sqlite3", [
      database,
      `UPDATE settings SET value = json_set(value, '$.step', 'start', '$.completedAtMs', ${Date.now()})
       WHERE key = 'onboarding' AND json_extract(value, '$.completedAtMs') IS NULL;
       SELECT changes() + (SELECT count(*) FROM settings WHERE key = 'onboarding'
         AND json_extract(value, '$.completedAtMs') IS NOT NULL);`,
    ])
      .toString()
      .trim();
    if (Number(changed) > 0) clearInterval(firstRunDone);
  } catch {
    // Not created yet.
  }
}, 1_000);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => app.kill(signal));
app.on("exit", (code) => process.exit(code ?? 0));
