// `pnpm dev:annotate-lab`: annotating a call (ADR 065) to try, with nothing of
// the user's touched. It builds sondine-annotate and starts its lab: a small
// window with a fake call, so the captures can be tried on the real screen:
// ⌃⌥⌘A, a stroke of the draw key (⌃ alone by default, held 250 ms), « regarde ici »
// heard (a button), the guards (the key + click, scroll or typing draw nothing), and
// the end after 10 s of quiet (a button skips it). Each fake call films into
// `~/.sondine-annotate-lab/films` (SONDINE_ANNOTATE_LAB_ROOT to move it): one
// film and one `annotation-NNN.json` per capture, with its strokes and the
// marks Hex's rules found. No Sondine data folder, no capture helper, no
// network.
//
//   pnpm --filter @sondine/desktop dev:annotate-lab [--fresh] [--quiet-ms <ms>] [--draw-key <key>]
//   pnpm --filter @sondine/desktop dev:annotate-lab --app [--fresh]
//
// `--app` starts the development app instead, on a data folder and a home of
// its own (`<root>/app`): the protocol fake of `sondine-audio` speaks on the
// microphone and starts a call in Zoom, so the conversation is a recorded
// call; annotating is on; main runs the real `sondine-annotate serve --demo`,
// which plays the lab's scripted gesture in each call (the real pointer left
// out), films the real screen, and leaves an annotation in the conversation.
// Only the lab's own database is written. Screen Recording goes to whatever
// started the app: run it from a terminal that has it (Localify's launchd job
// has none, and macOS never asks it). SONDINE_LAB_DEBUG_PORT opens DevTools'
// port.
//
// sondine-annotate runs responsible for itself (scripts/lab-disclaim.c): started
// by launchd through Localify, macOS would otherwise credit Screen Recording to
// the job's first process, which it never asks about. It asks for « sondine-
// annotate » the first time a fake call films.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const desktop = resolve(import.meta.dirname, "..");
const native = resolve(desktop, "../../native");
const root = process.env.SONDINE_ANNOTATE_LAB_ROOT ?? join(homedir(), ".sondine-annotate-lab");
const run = (command, args, cwd) => {
  const { status } = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (status !== 0) process.exit(status ?? 1);
};

if (process.argv.includes("--fresh")) rmSync(root, { recursive: true, force: true });
mkdirSync(join(root, "films"), { recursive: true });

run("swift", ["build", "-c", "release", "--product", "sondine-annotate"], native);
const disclaimSource = join(desktop, "scripts", "lab-disclaim.c");
const disclaim = join(root, "bin", "lab-disclaim");
if (!existsSync(disclaim) || statSync(disclaim).mtimeMs < statSync(disclaimSource).mtimeMs) {
  mkdirSync(dirname(disclaim), { recursive: true });
  run("cc", ["-O2", "-o", disclaim, disclaimSource], desktop);
}

if (process.argv.includes("--app")) {
  const appRoot = join(root, "app");
  for (const dir of ["data", "home"]) mkdirSync(join(appRoot, dir), { recursive: true });
  run(process.execPath, ["scripts/compile-messages.mjs"], desktop);
  const env = {
    ...process.env,
    HOME: join(appRoot, "home"),
    SONDINE_DATA_DIR: join(appRoot, "data"),
    SONDINE_DEV_NO_BROWSER: "1",
    SONDINE_LAB_LABEL: "Test annotation",
    SONDINE_FAKE_HELPER: "1",
    SONDINE_FAKE_CALL: "1",
    SONDINE_ANNOTATE_DEMO: "1",
    VITE_SONDINE_NO_EDITOR: "1",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.SONDINE_HELPER_HAL;
  const debugPort = process.env.SONDINE_LAB_DEBUG_PORT;
  const app = spawn(
    join(desktop, "node_modules/.bin/electron-vite"),
    ["dev", ...(debugPort === undefined ? [] : ["--remoteDebuggingPort", debugPort])],
    { cwd: desktop, env, stdio: "inherit" },
  );
  console.log(`[dev-annotate-lab] app in ${appRoot}, pid ${process.pid}`);
  // The first run counts as done, listening on and annotating on: the lab's
  // own database only, once core made it.
  const database = join(appRoot, "data", "sondine.db");
  const ready = setInterval(() => {
    const now = Date.now();
    const { status, stdout } = spawnSync("sqlite3", [
      database,
      `UPDATE settings SET value = json_set(value, '$.step', 'start', '$.completedAtMs', ${now})
         WHERE key = 'onboarding' AND json_extract(value, '$.completedAtMs') IS NULL;
       DELETE FROM settings WHERE key = 'capture.paused';
       INSERT INTO settings (key, value, updated_at_ms) VALUES ('annotate.enabled', 'true', ${now})
         ON CONFLICT(key) DO UPDATE SET value = 'true', updated_at_ms = ${now};
       SELECT count(*) FROM settings WHERE key = 'onboarding';`,
    ]);
    if (status === 0 && String(stdout).trim() === "1") {
      clearInterval(ready);
      console.log("[dev-annotate-lab] onboarding done, listening and annotating on");
    }
  }, 1_000);
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => app.kill(signal));
  app.on("exit", (code) => process.exit(code ?? 0));
} else {
  startLab();
}

function startLab() {
  const args = ["lab", "--folder", join(root, "films")];
  for (const flag of ["--quiet-ms", "--draw-key"]) {
    const at = process.argv.indexOf(flag);
    if (at !== -1 && process.argv[at + 1]) args.push(flag, process.argv[at + 1]);
  }
  const lab = spawn(disclaim, args, {
    env: { ...process.env, SONDINE_LAB_ELECTRON: join(native, ".build/release/sondine-annotate") },
    stdio: "inherit",
  });
  console.log(`[dev-annotate-lab] ${root}, pid ${process.pid}`);
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => lab.kill(signal));
  lab.on("exit", (code) => process.exit(code ?? 0));
}
