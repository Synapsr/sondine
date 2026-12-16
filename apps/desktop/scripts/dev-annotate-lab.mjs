// `pnpm dev:annotate-lab`: annotating a call (ADR 065) to try, with nothing of
// the user's touched. It builds sondine-annotate and starts its lab: a small
// window with a fake call, so ⌃⌥⌘A, ⇧ to draw, the pen, ✕, the pause and the
// last 15 seconds can be tried on the real screen. Each fake call films into
// `~/.sondine-annotate-lab/films` (SONDINE_ANNOTATE_LAB_ROOT to move it): the
// pieces of film, `film.json`, and one `annotation-NNN.json` per annotation,
// with its strokes and the marks Hex's rules found. No Sondine data folder, no
// capture helper, no network.
//
//   pnpm --filter @sondine/desktop dev:annotate-lab [--fresh] [--idle-ms <ms>]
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

const idle = process.argv.indexOf("--idle-ms");
const args = ["lab", "--folder", join(root, "films")];
if (idle !== -1 && process.argv[idle + 1]) args.push("--idle-ms", process.argv[idle + 1]);
const lab = spawn(disclaim, args, {
  env: { ...process.env, SONDINE_LAB_ELECTRON: join(native, ".build/release/sondine-annotate") },
  stdio: "inherit",
});
console.log(`[dev-annotate-lab] ${root}, pid ${process.pid}`);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => lab.kill(signal));
lab.on("exit", (code) => process.exit(code ?? 0));
