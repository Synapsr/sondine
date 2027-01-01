// Starts the app on a development data folder with fake audio hardware and
// connects to its window over the DevTools protocol, for the redesign's
// captures (shots.ts) and measurements (transcript-perf.ts). Nothing touches
// the user's data folder or real hardware.

import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { connect, type Page } from "./cdp.ts";
import { stopLaunch } from "./stop-launch.ts";

export const app = resolve(import.meta.dirname, "../..");

export interface Launched {
  readonly page: Page;
  /** The app's process group (detached: the launched process leads it), to read its processes. */
  readonly pgid: number;
  /** Stops the app and waits for it (core may hold its files a moment longer). */
  stop(): Promise<void>;
}

/**
 * The app on `data`, in the window's locale. `preview` runs the production
 * build (`electron-vite build` first), which is what users get; otherwise the
 * development server.
 */
export async function launch({
  data,
  locale = "fr",
  width = 1280,
  height = 820,
  preview = false,
  build = preview,
  log,
  beforeLoad,
  onStarted,
}: {
  readonly data: string;
  readonly locale?: string;
  readonly width?: number;
  readonly height?: number;
  readonly preview?: boolean;
  /** False: `preview` runs the build already in `out/`. */
  readonly build?: boolean;
  /** A file that keeps what the app logs. */
  readonly log?: string;
  /** Script run in the window before its own on every load. */
  readonly beforeLoad?: string;
  /** Called as soon as the app is started, with what stops it: a script stopped meanwhile can. */
  readonly onStarted?: (stop: () => Promise<void>) => void;
}): Promise<Launched> {
  await run("node", ["scripts/compile-messages.mjs"]);
  if (build) await run("npx", ["electron-vite", "build"]);
  const port = 9300 + Math.floor(Math.random() * 600);
  // The Swift helper on fake hardware when it is built; otherwise the
  // protocol fake, which takes no --hal.
  const helperBuilt = existsSync(resolve(app, "../../native/.build/release/sondine-audio"));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...(helperBuilt ? { SONDINE_HELPER_HAL: "fake" } : { SONDINE_FAKE_HELPER: "1" }),
    SONDINE_DATA_DIR: data,
    VITE_SONDINE_NO_EDITOR: "1",
  };
  delete env["ELECTRON_RUN_AS_NODE"];
  // The window keeps rendering behind other windows: a covered window would
  // run no frame, no ResizeObserver, and measure nothing that follows layout.
  const rendering = [
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
  ];
  // The production build runs as `electron .` on `out/`, without a development server.
  const child = spawn(
    "npx",
    preview
      ? ["electron", ".", `--remote-debugging-port=${port}`, ...rendering]
      : ["electron-vite", "dev", "--remoteDebuggingPort", String(port), "--", ...rendering],
    { cwd: app, env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  const kept = log === undefined ? null : createWriteStream(log, { flags: "a" });
  // Read in any case: a pipe nobody reads fills, and the app waits on it.
  child.stdout.on("data", (chunk: Buffer) => kept?.write(chunk));
  child.stderr.on("data", (chunk: Buffer) => kept?.write(chunk));
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-4000)));
  const stop = async () => {
    const exited = new Promise((done) => child.once("exit", done));
    if (child.pid !== undefined) stopLaunch(child.pid);
    await Promise.race([exited, sleep(10_000)]);
    await sleep(1000);
  };
  onStarted?.(stop);
  try {
    const page = await connect(port, 90_000);
    if (beforeLoad !== undefined) await page.beforeLoad(beforeLoad);
    await page.size(width, height);
    await page.shown(60_000);
    await page.eval(
      `localStorage.setItem("sondine.locale", ${JSON.stringify(locale)}); location.reload()`,
    );
    await sleep(500);
    await page.shown(30_000);
    return { page, stop, pgid: child.pid ?? 0 };
  } catch (error) {
    console.error(stderr);
    await stop();
    throw error;
  }
}

/** The preparation commands running now. */
const running = new Set<ChildProcess>();

export function run(command: string, args: readonly string[]): Promise<string> {
  return new Promise((done, fail) => {
    // In this script's group, so a Ctrl-C in the terminal reaches it as before.
    const p = spawn(command, args, { cwd: app, stdio: ["ignore", "pipe", "inherit"] });
    running.add(p);
    let out = "";
    p.stdout?.on("data", (chunk: Buffer) => (out += chunk.toString()));
    p.on("exit", (code) => {
      running.delete(p);
      if (code === 0) done(out);
      else fail(new Error(`${command} ${args.join(" ")} exited ${code}`));
    });
  });
}

/** Stops the preparation commands still running, by their PID (npx passes it on), and waits for them. */
export async function stopRuns(): Promise<void> {
  await Promise.all(
    [...running].map(async (p) => {
      const exited = new Promise((done) => p.once("exit", done));
      try {
        if (p.pid !== undefined) process.kill(p.pid, "SIGTERM");
      } catch {
        // Gone already.
      }
      await Promise.race([exited, sleep(10_000)]);
    }),
  );
}
