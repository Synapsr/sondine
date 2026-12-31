import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "@sondine/protocol";
import { DEFAULT_SHAPE, writeSyntheticSpool, type SpoolSummary } from "./synthetic.ts";

/** One start of the helper on a prepared data folder. */
export interface StartSample {
  readonly cold: boolean;
  /** Spawn to the `ready` answering `hello`. */
  readonly readyMs: number;
  /** Spawn to the first `track.open` of an `input:` track: its first drained block. */
  readonly microphoneMs: number;
  /** The helper's CPU time (user + system) at that moment. */
  readonly cpuMs: number;
}

export interface SpoolResult {
  readonly oldRuns: number;
  readonly spool: SpoolSummary;
  readonly samples: readonly StartSample[];
}

type Event = Record<string, unknown> & { readonly type: string };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The 1-min load average, read from `sysctl` (the bench refuses to measure above a limit). */
export function loadAverage(): number {
  const text = execFileSync("/usr/sbin/sysctl", ["-n", "vm.loadavg"], { encoding: "utf8" });
  return Number(text.replace(/[{}]/g, "").trim().split(/\s+/)[0]);
}

function cpuMs(pid: number): number {
  const text = execFileSync("/bin/ps", ["-o", "time=", "-p", String(pid)], {
    encoding: "utf8",
  }).trim();
  // [[hh:]mm:]ss.cc
  return Math.round(text.split(":").reduce((total, part) => total * 60 + Number(part), 0) * 1_000);
}

/**
 * An APFS disk image on the disk under test: detaching it drops its pages from the cache, so
 * the next start reads the disk (a cold cache without sudo). macOS mounts it under /Volumes.
 */
export class DiskImage {
  readonly image: string;
  readonly #name: string;
  #mountPoint: string | null = null;

  constructor(directory: string, name: string) {
    this.image = join(directory, `${name}.sparsebundle`);
    this.#name = `sondine-bench-${name}`;
  }

  get mountPoint(): string {
    if (this.#mountPoint === null) throw new Error(`${this.image} is not attached`);
    return this.#mountPoint;
  }

  create(): void {
    rmSync(this.image, { recursive: true, force: true });
    execFileSync("/usr/bin/hdiutil", [
      "create",
      "-quiet",
      "-type",
      "SPARSEBUNDLE",
      "-fs",
      "APFS",
      "-size",
      "20g",
      "-volname",
      this.#name,
      this.image,
    ]);
  }

  attach(): void {
    const output = execFileSync("/usr/bin/hdiutil", ["attach", "-nobrowse", this.image], {
      encoding: "utf8",
      // hdiutil warns that diskutil now does this; diskutil image needs macOS 26.
      stdio: ["ignore", "pipe", "ignore"],
    });
    const mounted = output
      .split("\n")
      .map((row) => row.split("\t").at(-1)?.trim() ?? "")
      .find((field) => field.startsWith("/Volumes/"));
    if (mounted === undefined) throw new Error(`${this.image}: no mount point in ${output}`);
    this.#mountPoint = mounted;
  }

  detach(): void {
    if (this.#mountPoint === null) return;
    execFileSync("/usr/bin/hdiutil", ["detach", "-quiet", this.#mountPoint]);
    this.#mountPoint = null;
  }
}

class Client {
  readonly #socket: Socket;
  #buffer = "";
  onEvent: (event: Event) => void = () => undefined;

  constructor(socket: Socket) {
    this.#socket = socket;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      this.#buffer += chunk;
      for (;;) {
        const at = this.#buffer.indexOf("\n");
        if (at < 0) break;
        const text = this.#buffer.slice(0, at);
        this.#buffer = this.#buffer.slice(at + 1);
        if (text !== "") this.onEvent(JSON.parse(text) as Event);
      }
    });
  }

  send(message: Record<string, unknown>): void {
    this.#socket.write(`${JSON.stringify(message)}\n`);
  }

  close(): void {
    this.#socket.destroy();
  }
}

const config = {
  type: "config",
  id: "config",
  microphone: {
    enabled: true,
    followCalls: false,
    allowedTransports: ["built-in", "usb", "thunderbolt", "pci"],
  },
  systemAudio: {
    enabled: false,
    appTaps: { enabled: false, max: 8, releaseAfterIdleMs: 30_000, releaseAfterSilenceMs: 120_000 },
  },
  excludedBundleIds: [],
  dictationBundleIds: [],
  holds: { calls: false, screen: false, schedule: [], networks: [], networkKey: "", lifted: [] },
  vad: { threshold: 0.5, minSpeechMs: 250, minSilenceMs: 800 },
  healthIntervalMs: 60_000,
};

/**
 * Starts `sondine-audio serve --hal fake` on `data` and connects as core would, without core's
 * 5 s hello timeout (the bench waits). Stops the helper by its pid before returning.
 */
export async function measureStart(
  helper: string,
  data: string,
  socket: string,
  cold: boolean,
  timeoutMs: number,
): Promise<StartSample> {
  rmSync(socket, { force: true });
  const startedAt = performance.now();
  const child = spawn(
    helper,
    ["serve", "--socket", socket, "--data", data, "--hal", "fake", "--vad", "none"],
    // stdin stays a pipe: its end without `quit` would make the helper reopen the app.
    { stdio: ["pipe", "ignore", "ignore"] },
  );
  const pid = child.pid;
  if (pid === undefined) throw new Error(`cannot start ${helper}`);
  try {
    let client: Client | null = null;
    while (client === null) {
      if (performance.now() - startedAt > timeoutMs) throw new Error("no socket");
      client = await new Promise<Client | null>((resolve) => {
        const attempt = connect(socket);
        attempt.once("connect", () => resolve(new Client(attempt)));
        attempt.once("error", () => resolve(null));
      });
      if (client === null) await sleep(10);
    }
    const connected = client;
    let readyMs = 0;
    const microphone = new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no microphone track")), timeoutMs);
      connected.onEvent = (event) => {
        if (event.type === "ready") {
          readyMs = performance.now() - startedAt;
          connected.send(config);
        } else if (
          event.type === "track.open" &&
          typeof event["trackKey"] === "string" &&
          event["trackKey"].startsWith("input:")
        ) {
          clearTimeout(timer);
          resolve(performance.now() - startedAt);
        }
      };
    });
    connected.send({
      type: "hello",
      id: "hello",
      protocol: PROTOCOL_VERSION,
      client: { name: "sondine-bench", version: "0" },
    });
    const microphoneMs = await microphone;
    const cpu = cpuMs(pid);
    connected.close();
    return {
      cold,
      readyMs: Math.round(readyMs),
      microphoneMs: Math.round(microphoneMs),
      cpuMs: cpu,
    };
  } finally {
    child.stdin?.end("quit\n");
    const exited = new Promise((resolve) => child.once("exit", resolve));
    const killer = setTimeout(() => process.kill(pid, "SIGKILL"), 5_000);
    await exited;
    clearTimeout(killer);
  }
}

export interface BenchOptions {
  readonly helper: string;
  readonly directory: string;
  readonly runs: readonly number[];
  readonly repeat: number;
  readonly maxLoad: number;
  readonly timeoutMs: number;
}

async function waitForQuiet(maxLoad: number): Promise<void> {
  for (let waited = 0; loadAverage() >= maxLoad; waited += 1) {
    if (waited === 0) console.error(`waiting for the 1-min load to fall under ${maxLoad}`);
    await sleep(5_000);
  }
}

export async function runBench(options: BenchOptions): Promise<SpoolResult[]> {
  mkdirSync(options.directory, { recursive: true });
  const results: SpoolResult[] = [];
  for (const oldRuns of options.runs) {
    const image = new DiskImage(options.directory, `spool-${oldRuns}`);
    image.create();
    image.attach();
    try {
      const data = join(image.mountPoint, "data");
      const spool = writeSyntheticSpool(join(data, "spool"), { ...DEFAULT_SHAPE, oldRuns });
      console.error(
        `${oldRuns} old runs: ${spool.manifests} manifests (${Math.round(spool.manifestBytes / 1e6)} MB), ${spool.pcmFiles} PCM files (${Math.round(spool.pcmBytes / 1e6)} MB)`,
      );
      const samples: StartSample[] = [];
      // Each start adds the fake microphone's short run to the spool, nothing else: recovery
      // changes nothing on a clean spool.
      for (let i = 0; i < options.repeat; i += 1) {
        for (const cold of [true, false]) {
          if (cold) {
            image.detach();
            image.attach();
          }
          await waitForQuiet(options.maxLoad);
          const load = loadAverage();
          const sample = await measureStart(
            options.helper,
            data,
            join(options.directory, "s.sock"),
            cold,
            options.timeoutMs,
          );
          console.error(
            `  ${cold ? "cold" : "warm"}: ready ${sample.readyMs} ms, microphone ${sample.microphoneMs} ms, CPU ${sample.cpuMs} ms (load ${load.toFixed(1)})`,
          );
          samples.push(sample);
        }
      }
      results.push({ oldRuns, spool, samples });
    } finally {
      image.detach();
      rmSync(image.image, { recursive: true, force: true });
    }
  }
  return results;
}

/** A markdown table of medians, cold and warm, per spool. */
export function resultTable(results: readonly SpoolResult[]): string {
  const median = (values: readonly number[]) => {
    const sorted = values.toSorted((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] ?? 0;
  };
  const rows = results.flatMap((result) =>
    [true, false].map((cold) => {
      const samples = result.samples.filter((sample) => sample.cold === cold);
      return `| ${result.oldRuns} | ${cold ? "cold" : "warm"} | ${median(samples.map((s) => s.readyMs))} | ${median(samples.map((s) => s.microphoneMs))} | ${median(samples.map((s) => s.cpuMs))} |`;
    }),
  );
  return [
    "| old runs | cache | ready (ms) | first microphone block (ms) | helper CPU (ms) |",
    "| ---: | --- | ---: | ---: | ---: |",
    ...rows,
  ].join("\n");
}
