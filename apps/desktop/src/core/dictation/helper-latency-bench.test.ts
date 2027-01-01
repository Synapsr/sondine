import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { buildVocabulary } from "@sondine/core";
import { DEFAULT_DICTATION_SETTINGS } from "@sondine/db";
import {
  PARAKEET_CAPABILITIES,
  PARAKEET_ULTRA_MANIFEST,
  PARAKEET_RESOURCES,
  type AsrEngine,
} from "@sondine/engines";
import { afterAll, beforeAll, describe, it } from "vitest";
import { DictationController } from "./controller";

// Opt-in: how long a dictation waits for the helper on a busy Mac
// (amended 2026-12-25), on the real `sondine-audio` with fake hardware
// (`--hal fake`: no permission, no microphone), through the real
// DictationController.
//
//   SONDINE_BENCH=1 SONDINE_BENCH_HELPER=<sondine-audio> [SONDINE_BENCH_LOAD=48] \
//     [SONDINE_BENCH_TRIALS=30] [SONDINE_BENCH_OUT=<file.json>] \
//     pnpm --filter @sondine/desktop exec vitest run src/core/dictation/helper-latency-bench.test.ts
//
// SONDINE_BENCH_LOAD busy processes (`yes`, at the default priority, as a
// build would run) are started first and stopped by their pid at the end;
// the trials wait until the load average passes 40. Each trial: start (its
// request to the helper's ack), 4.1 s held (the fake microphone's tone, one
// second in four, so speech is heard), stop (to its ack, and to the helper's
// `dictation.stopped`), and the release to the text core hands to main. The
// engine is a stand-in answering in 40 ms: no model is needed, and what is
// measured is the helper's part and core's. SONDINE_BENCH_IDLE=<s> instead
// measures the helper at rest, with no load: its CPU time and idle wakeups
// over that many seconds (`top`). Medians and worst cases; no audio kept.

const enabled = process.env["SONDINE_BENCH"] === "1";
const helperBinary = process.env["SONDINE_BENCH_HELPER"] ?? "";
const LOAD = Number(process.env["SONDINE_BENCH_LOAD"] ?? "48");
const TRIALS = Number(process.env["SONDINE_BENCH_TRIALS"] ?? "30");
const IDLE_S = Number(process.env["SONDINE_BENCH_IDLE"] ?? "0");
const OUT = process.env["SONDINE_BENCH_OUT"];
const HOLD_MS = 4_100;

function engine(): AsrEngine {
  return {
    manifest: PARAKEET_ULTRA_MANIFEST,
    capabilities: PARAKEET_CAPABILITIES,
    resources: PARAKEET_RESOURCES,
    state: () => "ready",
    pid: () => undefined,
    load: async () => ({ loadMs: 0 }),
    unload: async () => undefined,
    transcribe: async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return {
        requestId: request.id,
        text: "Bonjour.",
        stop: "complete",
        segments: [],
        languages: [],
        provenance: {
          engineId: "bench",
          engineVersion: "1",
          runtime: "bench",
          adapterClass: "product",
          modelSha256: "0",
          config: {},
        },
        metrics: { audioMs: 0, computeMs: 40 },
      };
    },
  };
}

type Event = Record<string, unknown> & { readonly type: string };

/** The helper's socket: JSON lines, requests answered by `replyTo`. */
class Client {
  readonly #socket: Socket;
  #buffer = "";
  #next = 0;
  readonly #waiting = new Map<string, (event: Event) => void>();
  onEvent: (event: Event) => void = () => undefined;

  constructor(socket: Socket) {
    this.#socket = socket;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      this.#buffer += chunk;
      for (;;) {
        const at = this.#buffer.indexOf("\n");
        if (at < 0) break;
        const line = this.#buffer.slice(0, at);
        this.#buffer = this.#buffer.slice(at + 1);
        if (line === "") continue;
        const event = JSON.parse(line) as Event;
        const replyTo = typeof event["replyTo"] === "string" ? event["replyTo"] : null;
        const waiter = replyTo === null ? undefined : this.#waiting.get(replyTo);
        if (replyTo !== null && waiter !== undefined) {
          this.#waiting.delete(replyTo);
          waiter(event);
        } else {
          this.onEvent(event);
        }
      }
    });
  }

  request(message: Record<string, unknown>): Promise<Event> {
    this.#next += 1;
    const id = `b${this.#next}`;
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, (event) =>
        event.type === "error" ? reject(new Error(String(event["message"]))) : resolve(event),
      );
      this.#socket.write(`${JSON.stringify({ ...message, id })}\n`);
    });
  }

  close(): void {
    this.#socket.destroy();
  }
}

function stats(values: readonly number[]): { median: number; p90: number; max: number } {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  return {
    median: Math.round(at(0.5)),
    p90: Math.round(at(0.9)),
    max: Math.round(sorted.at(-1) ?? 0),
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.runIf(enabled && helperBinary !== "")("the helper on a busy Mac", () => {
  let dir: string;
  let helper: ChildProcess;
  let client: Client;
  const busy: ChildProcess[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "sondine-helper-bench-"));
    const data = join(dir, "data");
    mkdirSync(data);
    const socket = join(dir, "a.sock");
    helper = spawn(
      helperBinary,
      ["serve", "--socket", socket, "--data", data, "--hal", "fake", "--vad", "none"],
      {
        stdio: ["pipe", "ignore", "ignore"],
      },
    );
    for (let i = 0; i < 100; i += 1) {
      await sleep(100);
      const ok = await new Promise<Socket | null>((resolve) => {
        const s = connect(socket);
        s.once("connect", () => resolve(s));
        s.once("error", () => resolve(null));
      });
      if (ok !== null) {
        client = new Client(ok);
        break;
      }
    }
    await client.request({
      type: "hello",
      protocol: 10,
      client: { name: "sondine-bench", version: "0" },
    });
    await client.request({
      type: "config",
      microphone: {
        enabled: true,
        followCalls: false,
        allowedTransports: ["built-in", "usb", "thunderbolt", "pci"],
      },
      systemAudio: {
        enabled: true,
        appTaps: {
          enabled: true,
          max: 8,
          releaseAfterIdleMs: 30_000,
          releaseAfterSilenceMs: 120_000,
        },
      },
      excludedBundleIds: [],
      dictationBundleIds: [],
      holds: {
        calls: false,
        screen: false,
        schedule: [],
        networks: [],
        networkKey: "",
        lifted: [],
      },
      vad: { threshold: 0.5, minSpeechMs: 250, minSilenceMs: 800 },
      healthIntervalMs: 60_000,
    });
  }, 30_000);

  afterAll(() => {
    for (const child of busy) if (child.pid !== undefined) process.kill(child.pid, "SIGKILL");
    client?.close();
    helper?.stdin?.end("quit\n");
    setTimeout(() => helper?.kill("SIGKILL"), 2_000).unref();
    rmSync(dir, { recursive: true, force: true });
  });

  it.runIf(IDLE_S > 0)(
    "costs this at rest",
    async () => {
      await sleep(10_000);
      const pid = String(helper.pid);
      const top = spawn(
        "top",
        ["-l", "2", "-s", String(IDLE_S), "-pid", pid, "-stats", "pid,cpu,time,idlew,mem"],
        {
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
      let output = "";
      top.stdout?.on("data", (chunk: Buffer) => {
        output += chunk.toString();
      });
      await new Promise((resolve) => top.once("close", resolve));
      const row =
        output
          .trim()
          .split("\n")
          .filter((line) => line.trim().startsWith(pid))
          .at(-1) ?? "";
      console.log(`idle ${IDLE_S} s: ${row}`);
      if (OUT !== undefined)
        writeFileSync(OUT, JSON.stringify({ idleSeconds: IDLE_S, top: row }, null, 2));
    },
    (IDLE_S + 60) * 1_000,
  );

  it.runIf(IDLE_S === 0)(
    "answers a dictation",
    async () => {
      for (let i = 0; i < LOAD; i += 1) {
        busy.push(spawn("/usr/bin/yes", [], { stdio: "ignore" }));
      }
      const loadStart = Date.now();
      while (LOAD > 0 && (loadavg()[0] ?? 0) < 40 && Date.now() - loadStart < 180_000)
        await sleep(1_000);
      const startAck: number[] = [];
      const stopAck: number[] = [];
      const toStopped: number[] = [];
      const toText: number[] = [];
      const loads: number[] = [];
      let releasedAt = 0;
      let delivered: ((at: number) => void) | null = null;
      let stoppedSeen: ((at: number) => void) | null = null;
      const controller = new DictationController({
        dataDir: join(dir, "data"),
        settings: () => ({ ...DEFAULT_DICTATION_SETTINGS, enabled: true }),
        saveSettings: () => ({ ...DEFAULT_DICTATION_SETTINGS, enabled: true }),
        post: (message) => {
          if (message.kind === "deliver") delivered?.(performance.now());
        },
        helper: {
          start: async (id, path) => {
            const at = performance.now();
            await client.request({ type: "dictation.start", dictationId: id, path });
            startAck.push(performance.now() - at);
          },
          stop: async (id) => {
            const at = performance.now();
            await client.request({ type: "dictation.stop", dictationId: id });
            stopAck.push(performance.now() - at);
          },
          cancel: async (id) => {
            await client.request({ type: "dictation.cancel", dictationId: id });
          },
        },
        engineFor: () => engine(),
        models: () => [],
        vocabulary: () => buildVocabulary({ names: [], corrections: [] }),
        record: () => undefined,
        mark: () => undefined,
        paused: () => false,
        keepPaused: () => undefined,
        isKept: () => false,
        episodeAudio: () => null,
      });
      client.onEvent = (event) => {
        const id = String(event["dictationId"] ?? "");
        if (event.type === "dictation.started")
          controller.started(id, event["private"] === true, event["held"] === true);
        if (event.type === "dictation.progress") {
          controller.progress(
            id,
            Number(event["samples"]),
            Number(event["level"]),
            event["private"] === true,
            event["speech"] === true,
            event["held"] === true,
          );
        }
        if (event.type === "dictation.stopped") {
          stoppedSeen?.(performance.now());
          void controller.stopped(
            id,
            Number(event["samples"]),
            event["speechHeard"] === true,
            String(event["reason"]),
            event["private"] === true,
            event["held"] === true,
          );
        }
      };
      for (let trial = 0; trial < TRIALS; trial += 1) {
        const id = randomUUID();
        loads.push(loadavg()[0] ?? 0);
        await controller.start(id);
        await sleep(HOLD_MS);
        const text = new Promise<number>((resolve) => {
          delivered = resolve;
        });
        const stopped = new Promise<number>((resolve) => {
          stoppedSeen = resolve;
        });
        releasedAt = performance.now();
        void controller.stop(id);
        toStopped.push((await stopped) - releasedAt);
        toText.push((await Promise.race([text, sleep(40_000).then(() => Infinity)])) - releasedAt);
        await sleep(400);
      }
      const result = {
        busyProcesses: LOAD,
        trials: TRIALS,
        load: stats(loads),
        startToAck: stats(startAck),
        stopToAck: stats(stopAck),
        stopToStopped: stats(toStopped),
        releaseToText: stats(toText),
      };
      console.log(JSON.stringify(result, null, 2));
      if (OUT !== undefined) writeFileSync(OUT, JSON.stringify(result, null, 2));
      await controller.close();
    },
    30 * 60_000,
  );
});
