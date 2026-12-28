import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DICOW_CAPABILITIES,
  DICOW_MANIFEST,
  DICOW_MODEL_SHA256,
  DICOW_RUNTIME,
  EngineError,
  NEMOTRON_ARTIFACT,
  NEMOTRON_CAPABILITIES,
  NEMOTRON_MANIFEST,
  NEMOTRON_RESOURCES,
  type AsrEngine,
  type AsrRequest,
  type AsrResult,
  type TranscribeOptions,
} from "@sondine/engines";
import {
  CHUNK_BYTES,
  claimPlace,
  createRemoteAsrEngine,
  formatServerLink,
  generateKeyPair,
  hello,
  leavePlace,
  listEngines,
  parseServerLink,
  readQuota,
  type Fetch,
  type ServerLink,
} from "@sondine/engines/remote";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.ts";
import {
  ClientStore,
  PLAN_MONTHLY_SECONDS,
  PLACE_IDLE_MS,
  TOPUP_SECONDS,
  TRIAL_SECONDS,
} from "../src/clients.ts";
import {
  CLAIMS_PER_DAY,
  createComputeServer,
  NEMOTRON_SERVED,
  OPENS_PER_SECOND,
  type BetaOptions,
  type ServerEngine,
} from "../src/server.ts";
import { Sessions, type ServerLog, type SessionLimits } from "../src/sessions.ts";
import { causeOf, cgroupMemoryFields, workerExitFields } from "../src/worker-failure.ts";

const RATE = 16_000;
let state: string;
let cleanups: (() => Promise<void> | void)[];

beforeEach(() => {
  state = mkdtempSync(join(tmpdir(), "sondine-compute-"));
  cleanups = [() => rmSync(state, { recursive: true, force: true })];
});

afterEach(async () => {
  for (const cleanup of cleanups.toReversed()) await cleanup();
});

type Transcribe = (request: AsrRequest, options: TranscribeOptions) => Promise<AsrResult>;

const heard = (request: AsrRequest, text = "bonjour"): AsrResult => ({
  requestId: request.id,
  text,
  stop: "complete",
  segments: [
    {
      startSec: 0,
      endSec: 0.5,
      text,
      speaker: 0,
      tokens: [{ startSec: 0, endSec: 0.5, text }],
    },
  ],
  languages: ["fr"],
  provenance: {
    engineId: NEMOTRON_MANIFEST.id,
    engineVersion: NEMOTRON_MANIFEST.version,
    runtime: "speech.cpp test",
    adapterClass: "product",
    modelSha256: "x",
    config: {},
  },
  metrics: { audioMs: 0, computeMs: 12 },
});

function fakeEngine(transcribe: Transcribe): AsrEngine & {
  unloads: number;
  /** When the last transcription ended and the model last left, by `performance.now()`. */
  doneAt: number;
  unloadAt: number;
} {
  let busy = false;
  const engine = {
    unloads: 0,
    doneAt: 0,
    unloadAt: 0,
    manifest: NEMOTRON_MANIFEST,
    capabilities: NEMOTRON_CAPABILITIES,
    resources: NEMOTRON_RESOURCES,
    state: () => (busy ? ("busy" as const) : ("ready" as const)),
    pid: () => undefined,
    load: async () => ({ loadMs: 0 }),
    unload: async () => {
      engine.unloads += 1;
      engine.unloadAt = performance.now();
    },
    transcribe: async (request: AsrRequest, options: TranscribeOptions = {}) => {
      if (busy) throw new EngineError("rejected", "two at once");
      busy = true;
      try {
        return await transcribe(request, options);
      } finally {
        busy = false;
        engine.doneAt = performance.now();
      }
    },
  };
  return engine;
}

async function serve(
  transcribe: Transcribe = async (request) => heard(request),
  options: {
    readonly beta?: BetaOptions;
    readonly limits?: Partial<SessionLimits>;
    readonly now?: () => number;
    readonly log?: ServerLog;
    readonly engine?: ServerEngine;
  } = {},
) {
  const clients = new ClientStore(state, options.now);
  const engine = fakeEngine(transcribe);
  const sessions = new Sessions({
    engine,
    ...(options.log === undefined ? {} : { log: options.log }),
    known: (id) => clients.has(id),
    onTranscribed: (id, seconds) =>
      clients.charge(id, seconds, options.beta?.secondsPerMonth ?? null),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
  });
  const server = createComputeServer({
    clients,
    sessions,
    name: "test",
    beta: options.beta ?? null,
    pollHoldMs: 50,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.engine === undefined ? {} : { engines: [options.engine] }),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await sessions.stop();
  });
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const serverKey = clients.key().publicKey.toString("base64url");
  const link = (name = "mac"): ServerLink => ({
    endpoint,
    serverKey,
    token: clients.add("own", name).token,
  });
  return { clients, sessions, engine, endpoint, serverKey, link };
}

const remote = (link: ServerLink, extra: { fetch?: Fetch; patienceMs?: number } = {}) =>
  createRemoteAsrEngine({ link, locality: "own", retryMs: 5, patienceMs: 200, ...extra });

const audio = (samples: number) =>
  Int16Array.from({ length: samples }, (_, index) => (index * 7919) % 30_000);

const request = (samples: Int16Array, id = "r1"): AsrRequest => ({
  id,
  samples,
  sampleRate: RATE,
  speakers: true,
  timestamps: true,
});

describe("a transcription", () => {
  it("sends the same audio, in chunks, and brings the words back", async () => {
    let received: AsrRequest | null = null;
    const { link, sessions } = await serve(async (asked, { onProgress }) => {
      received = { ...asked, samples: asked.samples.slice() };
      onProgress?.(0.5);
      return heard(asked);
    });
    const samples = audio(Math.floor((CHUNK_BYTES * 2.5) / 2));
    const progress: number[] = [];
    const result = await remote(link()).transcribe(request(samples), {
      onProgress: (done) => progress.push(done),
    });
    expect(received).toMatchObject({ speakers: true, timestamps: true });
    expect(Buffer.compare(Buffer.from(received!.samples.buffer), Buffer.from(samples.buffer))).toBe(
      0,
    );
    expect(result).toMatchObject({ requestId: "r1", text: "bonjour", stop: "complete" });
    expect(result.segments[0]?.tokens).toHaveLength(1);
    expect(result.provenance.config).toMatchObject({ locality: "own" });
    expect(progress.length).toBeGreaterThan(0);
    await expect.poll(() => sessions.size).toBe(0);
  });

  it("never shows the audio, the token or the text on the wire", async () => {
    const { link } = await serve(async (asked) => heard(asked, "secret sentence"));
    const own = link();
    const seen: Buffer[] = [];
    const spy: Fetch = async (url, init) => {
      if (init.body instanceof Uint8Array) seen.push(Buffer.from(init.body));
      const response = await fetch(url, init);
      const body = Buffer.from(await response.arrayBuffer());
      seen.push(body);
      return new Response(response.status === 204 ? null : body, { status: response.status });
    };
    const samples = new Int16Array(RATE).fill(0x4142);
    await remote(own, { fetch: spy }).transcribe(request(samples));
    const wire = Buffer.concat(seen);
    expect(wire.includes(Buffer.from("secret sentence"))).toBe(false);
    expect(wire.includes(Buffer.from(own.token))).toBe(false);
    expect(wire.includes(Buffer.from("BABABABABABA"))).toBe(false);
  });

  it("never sends the user's words: the server reads none in what it opens (ADR 046)", async () => {
    let received: AsrRequest | null = null;
    const { link } = await serve(async (asked) => {
      received = asked;
      return heard(asked);
    });
    // What the server decrypts, read where it parses it: every message of the request.
    const parse = vi.spyOn(JSON, "parse");
    try {
      await remote(link()).transcribe({
        ...request(audio(RATE)),
        words: ["Sondine", "Localify"],
      });
      const read = parse.mock.calls.map(([text]) => String(text));
      expect(read.some((text) => text.includes('"kind":"asr"'))).toBe(true);
      for (const text of read) expect(text).not.toMatch(/Sondine|Localify|"words"/);
    } finally {
      parse.mockRestore();
    }
    expect(received).not.toBeNull();
    expect(received).not.toHaveProperty("words");
  });

  it("keeps no trace of it on disk", async () => {
    const { link } = await serve(async (asked) => heard(asked, "secret sentence"));
    await remote(link()).transcribe(request(audio(RATE)));
    const files = readdirSync(state, { recursive: true, withFileTypes: true }).filter((entry) =>
      entry.isFile(),
    );
    for (const file of files) {
      expect(readFileSync(join(file.parentPath, file.name), "utf8")).not.toContain("secret");
    }
  });

  it("passes on the model's own failures, and calls the rest a crash", async () => {
    const errors = [
      new EngineError("invalid_output", "no times", { reason: "untimed" }),
      new EngineError("deadline", "too long"),
    ];
    const logged: Readonly<Record<string, string | number>>[] = [];
    const { link } = await serve(
      async () => {
        throw errors.shift() ?? new Error("none left");
      },
      { log: (event, fields) => logged.push({ event, ...fields }) },
    );
    const engine = remote(link());
    await expect(engine.transcribe(request(audio(RATE)))).rejects.toMatchObject({
      code: "invalid_output",
      reason: "untimed",
    });
    await expect(engine.transcribe(request(audio(RATE)))).rejects.toMatchObject({
      code: "crashed",
    });
    // The reason is a fixed code: it says why without the model's words.
    expect(logged.filter((entry) => entry["event"] === "failed")).toEqual([
      { event: "failed", code: "invalid_output", reason: "untimed" },
      { event: "failed", code: "deadline" },
    ]);
  });

  describe("how the speech worker failed, in its log", () => {
    const STDERR = "\n--- speech worker stderr (last 8 KiB) ---\n";
    async function loggedFor(error: EngineError) {
      const logged: Readonly<Record<string, string | number>>[] = [];
      const { link } = await serve(
        async () => {
          throw error;
        },
        { log: (event, fields) => logged.push({ event, ...fields }) },
      );
      // A model that did not load is the server's trouble: its Mac waits (`server_busy`).
      await expect(remote(link()).transcribe(request(audio(RATE)))).rejects.toMatchObject({
        code: error.code === "load_failed" ? "server_busy" : "crashed",
      });
      return logged;
    }

    it("says the phase, the exit and a known cause, never the worker's words", async () => {
      const logged = await loggedFor(
        new EngineError(
          "load_failed",
          `the worker exited (exit 134) before ready${STDERR}ggml_cuda_init: found 1 CUDA devices\nfailed to allocate 2.1 GiB in /srv/sondine/model/model.gguf\nAborted`,
        ),
      );
      expect(logged.filter((entry) => entry["event"] === "failed")).toEqual([
        { event: "failed", code: "load_failed", phase: "load", exit: "exit 134", cause: "memory" },
      ]);
    });

    it.each([
      ["a path relative to a home", "Alice/model.gguf: failed to load model"],
      ["a file name alone", "private-model.gguf: CUDA error 700"],
      ["a path with a space", '"/tmp/Alice Smith/model.gguf": out of memory'],
      ["a Windows path", "C:\\Users\\Alice\\private-model.gguf: vk::DeviceLostError"],
      ["a tail cut in the middle of a path", "ice Smith/private-model.gguf\nSegmentation fault"],
    ])("keeps no name from %s", async (_, stderr) => {
      const logged = await loggedFor(
        new EngineError(
          "crashed",
          `the worker exited (signal SIGSEGV) during request s3cr3t-s3ss10n${STDERR}${stderr}`,
        ),
      );
      const line = JSON.stringify(logged);
      for (const word of ["Alice", "Smith", "private", "model.gguf", "Users", "tmp", "ice"]) {
        expect(line).not.toContain(word);
      }
      expect(logged.find((entry) => entry["event"] === "failed")).toMatchObject({
        code: "crashed",
        phase: "request",
        exit: "signal SIGSEGV",
      });
    });

    it("never keeps the session's id from a crash with a short stderr", async () => {
      const logged = await loggedFor(
        new EngineError(
          "crashed",
          `the worker exited (signal SIGKILL) during request s3cr3t-s3ss10n${STDERR}Killed`,
        ),
      );
      expect(JSON.stringify(logged)).not.toContain("s3cr3t");
      expect(logged.find((entry) => entry["event"] === "failed")).toEqual({
        event: "failed",
        code: "crashed",
        phase: "request",
        exit: "signal SIGKILL",
      });
    });

    it("tells a full card by Vulkan's words, and the worker's fatal code, never its message", async () => {
      const logged = await loggedFor(
        new EngineError(
          "load_failed",
          `the worker could not start: model_load (device): /home/alice/model.gguf did not fit${STDERR}ggml_vulkan: Found 1 Vulkan devices:\nggml_vulkan: 0 = Some Card (Vendor) | uma: 0 | fp16: 1\nggml_vulkan: Device memory allocation of size 5312000000 failed.\nvk::Device::allocateMemory: ErrorOutOfDeviceMemory`,
        ),
      );
      expect(logged.filter((entry) => entry["event"] === "failed")).toEqual([
        {
          event: "failed",
          code: "load_failed",
          phase: "start",
          fatal: "model_load",
          cause: "memory",
        },
      ]);
      expect(JSON.stringify(logged)).not.toContain("alice");
    });

    it("takes no cause from the Vulkan banner, only from a Vulkan error", () => {
      const banner =
        "ggml_vulkan: Found 1 Vulkan devices:\nggml_vulkan: 0 = Some Card (Vendor) | uma: 0";
      expect(causeOf(banner)).toBeNull();
      expect(causeOf(`${banner}\nggml_vulkan: vk::Queue::submit: ErrorDeviceLost`)).toBe("vulkan");
      expect(causeOf(`${banner}\nggml_vulkan: pipeline creation failed`)).toBe("vulkan");
      expect(causeOf(`${banner}\nVK_ERROR_INITIALIZATION_FAILED`)).toBe("vulkan");
    });

    it("says the container's memory when the worker was killed, and nothing it cannot read", () => {
      const cgroup: Record<string, string> = {
        "memory.peak": `${16 * 1024 ** 3}\n`,
        "memory.max": `${16 * 1024 ** 3}\n`,
        "memory.events": "low 0\nhigh 0\nmax 12\noom 3\noom_kill 3\n",
      };
      const killed = {
        pid: 12,
        code: null,
        signal: "SIGKILL",
        during: "busy",
        expected: false,
        stderrTail: "",
      } as const;
      expect(workerExitFields(killed, (name) => cgroup[name] ?? null)).toEqual({
        code: -1,
        signal: "SIGKILL",
        during: "busy",
        peakMiB: 16_384,
        limitMiB: 16_384,
        oomKills: 3,
      });
      // No limit set, or no cgroup v2: only what is there.
      expect(cgroupMemoryFields((name) => (name === "memory.max" ? "max\n" : null))).toEqual({});
      // Another way to die says nothing of memory.
      expect(
        workerExitFields({ ...killed, signal: "SIGSEGV" }, (name) => cgroup[name] ?? null),
      ).toEqual({ code: -1, signal: "SIGSEGV", during: "busy" });
    });

    it("says a worker that died unasked how it ended and why, and nothing of one asked to stop", () => {
      expect(
        workerExitFields(
          {
            pid: 12,
            code: null,
            signal: "SIGKILL",
            during: "busy",
            expected: false,
            stderrTail: "C:\\Users\\Alice\\x.gguf\nggml_vulkan: Device lost",
          },
          () => null,
        ),
      ).toEqual({ code: -1, signal: "SIGKILL", during: "busy", cause: "gpu-lost" });
      expect(
        workerExitFields({
          pid: 12,
          code: 0,
          signal: null,
          during: "ready",
          expected: true,
          stderrTail: "out of memory",
        }),
      ).toBeNull();
    });
  });

  it("answers busy when the model does not load: the Mac waits and sends it again, nothing counted", async () => {
    let loads = 0;
    const { link, sessions, clients } = await serve(async (asked) => {
      loads += 1;
      if (loads === 1) throw new EngineError("load_failed", "the worker could not start: x");
      return heard(asked);
    });
    const own = link();
    const id = clients.list()[0]?.id ?? "";
    const before = JSON.stringify(clients.usage(id));
    await expect(remote(own).transcribe(request(audio(RATE)))).rejects.toMatchObject({
      code: "server_busy",
    });
    // Forgotten at once, and not charged.
    expect(sessions.size).toBe(0);
    expect(JSON.stringify(clients.usage(id))).toBe(before);
    // The card free again: the same audio goes through.
    await expect(remote(own).transcribe(request(audio(RATE)))).resolves.toMatchObject({
      text: "bonjour",
    });
  });

  it("refuses times outside the audio it sent", async () => {
    const { link } = await serve(async (asked) => {
      const result = heard(asked);
      return { ...result, segments: [{ ...result.segments[0]!, endSec: 90 }] };
    });
    await expect(remote(link()).transcribe(request(audio(RATE)))).rejects.toMatchObject({
      code: "invalid_output",
    });
  });

  it("sends nothing more once it may not, and the server forgets it", async () => {
    const { link, sessions } = await serve();
    let allowed = 2;
    const sending = remote(link()).transcribe(request(audio(CHUNK_BYTES * 2)), {
      maySend: () => allowed-- > 0,
    });
    await expect(sending).rejects.toMatchObject({ code: "cancelled" });
    await expect.poll(() => sessions.size, { timeout: 5_000 }).toBe(0);
  });

  it("cancels the server's work with the signal", async () => {
    let started = false;
    let stopped = false;
    const { link } = await serve(
      (_, { signal }) =>
        new Promise((_resolve, reject) => {
          started = true;
          signal?.addEventListener("abort", () => {
            stopped = true;
            reject(new EngineError("cancelled", "stopped"));
          });
        }),
    );
    const controller = new AbortController();
    const running = remote(link()).transcribe(request(audio(RATE)), {
      signal: controller.signal,
    });
    running.catch(() => undefined);
    // Once the server has the audio and works on it: sooner, there is no work to stop.
    await expect.poll(() => started, { timeout: 5_000 }).toBe(true);
    controller.abort();
    await expect(running).rejects.toMatchObject({ code: "cancelled" });
    await expect.poll(() => stopped, { timeout: 5_000 }).toBe(true);
  });

  it("survives a connection that drops, and gives up on one that stays down", async () => {
    const { link } = await serve();
    let calls = 0;
    const flaky: Fetch = async (url, init) => {
      // First messages are not tried again: a lost one fails the request, which Sondine sends later.
      if (url.endsWith("/v1/open")) return fetch(url, init);
      calls += 1;
      // The answer to every second chunk or poll is lost after the server took it.
      const response = await fetch(url, init);
      if (calls % 2 === 0) {
        await response.arrayBuffer();
        throw new TypeError("dropped");
      }
      return response;
    };
    // Patience is counted from the first try: a slow runner's round trip must
    // not use it up before the second try, which the server answers.
    const result = await remote(link(), { fetch: flaky, patienceMs: 60_000 }).transcribe(
      request(audio(CHUNK_BYTES * 2)),
    );
    expect(result.text).toBe("bonjour");
    const down: Fetch = async () => {
      throw new TypeError("down");
    };
    await expect(
      remote(link(), { fetch: down }).transcribe(request(audio(RATE))),
    ).rejects.toMatchObject({ code: "network_unavailable" });
  });

  it("takes turns between Macs", async () => {
    const order: number[] = [];
    const gates: (() => void)[] = [];
    const { link } = await serve(async (asked) => {
      order.push(asked.samples.length);
      await new Promise<void>((resolve) => gates.push(resolve));
      return heard(asked);
    });
    const [first, second] = [link("a"), link("b")];
    // A request is queued once the server answered its one chunk.
    let uploaded = 0;
    const counting: Fetch = async (url, init) => {
      const response = await fetch(url, init);
      if (init.method === "PUT") uploaded += 1;
      return response;
    };
    // The first Mac sends two before the second sends one.
    const all = [remote(first, { fetch: counting }).transcribe(request(audio(RATE + 1)))];
    await expect.poll(() => order.length).toBe(1);
    all.push(remote(first, { fetch: counting }).transcribe(request(audio(RATE + 2))));
    await expect.poll(() => uploaded).toBe(2);
    all.push(remote(second, { fetch: counting }).transcribe(request(audio(RATE + 3))));
    await expect.poll(() => uploaded).toBe(3);
    for (let count = 1; count <= 3; count += 1) {
      await expect.poll(() => gates.length).toBe(count);
      gates[count - 1]?.();
    }
    await Promise.all(all);
    expect(order).toEqual([RATE + 1, RATE + 3, RATE + 2]);
  });
});

describe("the model on the card", () => {
  it("leaves the card a while after its last request", async () => {
    const { link, engine } = await serve(async (asked) => heard(asked), {
      limits: { unloadMs: 1_500 },
    });
    await remote(link()).transcribe(request(audio(RATE)));
    await expect.poll(() => engine.unloads, { timeout: 5_000 }).toBe(1);
    // Measured on the engine, not against the reply: a slow runner may hand
    // the result back after the model has already left.
    expect(engine.unloadAt - engine.doneAt).toBeGreaterThanOrEqual(1_500);
  });

  it("stays on the card when told to", async () => {
    const { link, engine } = await serve(async (asked) => heard(asked), {
      limits: { unloadMs: Number.POSITIVE_INFINITY },
    });
    await remote(link()).transcribe(request(audio(RATE)));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(engine.unloads).toBe(0);
  });
});

describe("what is between a Mac and its server", () => {
  /** Opens a session as a Mac does, then leaves it to the test. */
  async function opened() {
    const server = await serve(() => new Promise(() => undefined));
    const own = server.link();
    const urls: { url: string; init: RequestInit }[] = [];
    const controller = new AbortController();
    const spy: Fetch = (url, init) => {
      urls.push({ url, init });
      return fetch(url, init);
    };
    const running = remote(own, { fetch: spy }).transcribe(request(audio(RATE)), {
      signal: controller.signal,
    });
    running.catch(() => undefined);
    await expect.poll(() => urls.some(({ init }) => init.method === "PUT")).toBe(true);
    // A command is a POST to the session; first messages go to `/v1/open`.
    const isCommand = ({ url, init }: { url: string; init: RequestInit }) =>
      init.method === "POST" && url.includes("/v1/s/");
    await expect.poll(() => urls.some(isCommand)).toBe(true);
    const command = urls.findLast(isCommand)!;
    return { ...server, own, controller, running, command };
  }

  it("cannot read, keep alive or drop a session by its address", async () => {
    const { sessions, command, controller } = await opened();
    for (const method of ["GET", "DELETE"]) {
      expect((await fetch(command.url, { method })).status).toBe(405);
    }
    expect((await fetch(command.url, { method: "POST", body: "x".repeat(40) })).status).toBe(400);
    // The Mac's own command, sent again.
    const again = await fetch(command.url, command.init);
    expect(again.status).toBe(400);
    expect(sessions.size).toBe(1);
    controller.abort();
    await expect.poll(() => sessions.size).toBe(0);
  });

  it("cannot pass off audio it dropped as arrived: it goes again", async () => {
    const { link } = await serve();
    let dropped = 0;
    const swallowing: Fetch = async (url, init) => {
      if (init.method === "PUT" && dropped < 2) {
        dropped += 1;
        return new Response(null, { status: 204 });
      }
      return fetch(url, init);
    };
    const result = await remote(link(), { fetch: swallowing }).transcribe(
      request(audio(CHUNK_BYTES)),
    );
    expect(result.text).toBe("bonjour");
    const never: Fetch = async (url, init) =>
      init.method === "PUT" ? new Response(null, { status: 204 }) : fetch(url, init);
    await expect(
      remote(link("b"), { fetch: never }).transcribe(request(audio(RATE))),
    ).rejects.toMatchObject({ code: "network_unavailable" });
  });

  it("cannot hold a Mac forever: no change ends the wait", async () => {
    const { link } = await serve(() => new Promise(() => undefined));
    await expect(
      createRemoteAsrEngine({ link: link(), locality: "own", stalledMs: 150 }).transcribe(
        request(audio(RATE)),
      ),
    ).rejects.toMatchObject({ code: "network_unavailable" });
  });

  it("never lets a server's words into an error", async () => {
    const logged: string[] = [];
    const { link } = await serve(
      async () => {
        throw new EngineError("invalid_output", "no", { reason: "a sentence someone said" });
      },
      { log: (event, fields) => logged.push(JSON.stringify({ event, ...fields })) },
    );
    const failure = await remote(link())
      .transcribe(request(audio(RATE)))
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "invalid_output", reason: undefined });
    expect(logged.join("\n")).not.toContain("someone said");
  });

  it("cannot fill the server's memory with strangers' first messages", async () => {
    // One second for all: a slow runner spreads the messages over several,
    // and each second reads its own share.
    const at = Date.now();
    const { link } = await serve(undefined, { now: () => at });
    const stranger = { ...link(), token: Buffer.alloc(32, 3).toString("base64url") };
    const codes = await Promise.all(
      Array.from({ length: OPENS_PER_SECOND * 3 }, () =>
        hello(stranger).catch((error: EngineError) => error.code),
      ),
    );
    const count = (code: string) => codes.filter((each) => each === code).length;
    expect(count("unauthorized")).toBe(OPENS_PER_SECOND);
    expect(count("network_unavailable")).toBe(OPENS_PER_SECOND * 2);
  });
});

describe("who may use a server", () => {
  it("greets a Mac it knows, and refuses another token, key or model", async () => {
    const { link, clients, endpoint } = await serve();
    const own = link();
    await expect(hello(own)).resolves.toMatchObject({ kind: "hello", name: "test" });
    const stranger = { ...own, token: Buffer.alloc(32, 1).toString("base64url") };
    await expect(hello(stranger)).rejects.toMatchObject({ code: "unauthorized" });
    const impostor = { ...own, serverKey: generateKeyPair().publicKey.toString("base64url") };
    await expect(hello(impostor)).rejects.toMatchObject({ code: "server_mismatch" });
    const id = clients.find(own.token)?.id ?? "";
    clients.remove(id);
    await expect(hello(own)).rejects.toMatchObject({ code: "unauthorized" });
    await expect(remote(own).transcribe(request(audio(RATE)))).rejects.toMatchObject({
      code: "unauthorized",
    });
    // Every body that is not ours is refused without a word.
    const junk = await fetch(`${endpoint}/v1/open`, { method: "POST", body: "hello" });
    expect(junk.status).toBe(400);
    expect((await fetch(`${endpoint}/v1/open`)).status).toBe(404);
    expect((await fetch(`${endpoint}/v1/s/${"0".repeat(32)}`)).status).toBe(404);
  });

  it("stops what a removed Mac already started", async () => {
    let started = false;
    let stopped = false;
    const { link, clients, sessions } = await serve(
      (_, { signal }) =>
        new Promise((_resolve, reject) => {
          started = true;
          signal?.addEventListener("abort", () => {
            stopped = true;
            reject(new EngineError("cancelled", "stopped"));
          });
        }),
    );
    const own = link();
    const running = remote(own).transcribe(request(audio(RATE)));
    running.catch(() => undefined);
    // The session opens before the audio is in: wait for the work itself.
    await expect.poll(() => started, { timeout: 5_000 }).toBe(true);
    clients.remove(clients.find(own.token)!.id);
    await expect(running).rejects.toMatchObject({ code: "server_busy" });
    await expect.poll(() => stopped, { timeout: 5_000 }).toBe(true);
    await expect.poll(() => sessions.size, { timeout: 5_000 }).toBe(0);
  });

  it("refuses a first message sent again, or from a clock too far off", async () => {
    const { link } = await serve();
    const own = link();
    let captured: RequestInit | null = null;
    const spy: Fetch = (url, init) => {
      captured = init;
      return fetch(url, init);
    };
    await hello(own, { fetch: spy });
    const again: Fetch = (url) => fetch(url, captured!);
    // The answer is sealed for the first asker: the replay reads nothing.
    await expect(hello(own, { fetch: again })).rejects.toMatchObject({ code: "server_mismatch" });
    await expect(hello(own, { now: () => Date.now() - 3_600_000 })).rejects.toMatchObject({
      reason: "clock",
    });
  });

  it("says it is busy rather than hold too much", async () => {
    const { link, sessions } = await serve(() => new Promise(() => undefined), {
      limits: { maxPerClient: 1 },
    });
    const own = link();
    const controller = new AbortController();
    const first = remote(own).transcribe(request(audio(RATE)), { signal: controller.signal });
    first.catch(() => undefined);
    await expect.poll(() => sessions.size).toBe(1);
    await expect(remote(own).transcribe(request(audio(RATE)))).rejects.toMatchObject({
      code: "server_busy",
    });
    controller.abort();
    await expect(first).rejects.toMatchObject({ code: "cancelled" });
  });

  it("forgets a session its Mac left", async () => {
    let at = 1_000_000;
    const { sessions, link } = await serve(undefined, { now: () => Date.now() });
    const own = link();
    expect(own.token).toHaveLength(43);
    const idle = new Sessions({
      engine: fakeEngine(async (asked) => heard(asked)),
      now: () => at,
      limits: { idleMs: 10 },
    });
    cleanups.push(() => idle.stop());
    expect(sessions.size).toBe(0);
    const channel = {
      toServer: { wipe: () => undefined },
      toClient: { wipe: () => undefined },
    } as never;
    idle.add("a".repeat(32), "c", channel, {
      modelSha256: "0".repeat(64),
      engineVersion: "2",
      samples: 10,
      speakers: true,
      timestamps: true,
    });
    at += 100;
    await expect.poll(() => idle.size, { timeout: 8_000 }).toBe(0);
  }, 10_000);
});

describe("the beta's places", () => {
  const beta = { places: 2, secondsPerMonth: 3 };

  it("gives one in one call, up to the limit, and back when left", async () => {
    const { endpoint, serverKey } = await serve(undefined, { beta });
    const server = { endpoint, serverKey };
    const first = await claimPlace(server);
    await claimPlace(server);
    await expect(claimPlace(server)).rejects.toMatchObject({ refusal: "full" });
    await leavePlace({ ...server, token: first });
    // The address used its claims of the day: the limit holds whatever is free.
    expect(CLAIMS_PER_DAY).toBe(3);
    await expect(claimPlace(server)).rejects.toMatchObject({ refusal: "busy" });
  });

  it("has none unless it is opened", async () => {
    const { endpoint, serverKey } = await serve();
    await expect(claimPlace({ endpoint, serverKey })).rejects.toMatchObject({
      refusal: "closed",
    });
  });

  it("takes a place back once closed", async () => {
    const { endpoint, serverKey, clients } = await serve();
    const { id, token } = clients.add("beta", "beta");
    await leavePlace({ endpoint, serverKey, token });
    expect(clients.has(id)).toBe(false);
  });

  it("frees a place nobody used for two weeks, never one in use", () => {
    let at = Date.UTC(2026, 10, 24);
    const clients = new ClientStore(state, () => at);
    const first = clients.claim(2)!;
    const second = clients.claim(2)!;
    expect(clients.claim(2)).toBeNull();
    at += PLACE_IDLE_MS + 1;
    clients.charge(clients.find(second)!.id, 1);
    expect(clients.claim(2)).not.toBeNull();
    expect(clients.find(first)).toBeNull();
    expect(clients.find(second)).not.toBeNull();
    expect(clients.claim(2)).toBeNull();
  });

  it("stops at the month's hours, counted again the next month", async () => {
    let at = Date.now();
    const { endpoint, serverKey, clients } = await serve(undefined, { beta, now: () => at });
    const link = { endpoint, serverKey, token: await claimPlace({ endpoint, serverKey }) };
    const engine = remote(link);
    await engine.transcribe(request(audio(RATE * 2)));
    expect(clients.usage(clients.find(link.token)!.id).seconds).toBe(2);
    await expect(engine.transcribe(request(audio(RATE * 2)))).rejects.toMatchObject({
      code: "quota_exhausted",
    });
    at += 40 * 24 * 3_600_000;
    expect(clients.usage(clients.find(link.token)!.id).seconds).toBe(0);
  });
});

describe("plans, trial and top-ups (Wave 1)", () => {
  it("counts two Macs on one place together, against the same hours (ADR 047)", async () => {
    let calls = 0;
    const { endpoint, serverKey, clients } = await serve(async (asked) => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return heard(asked);
    });
    const { id, token } = clients.add("beta", "two-macs", { plan: "trial", limitSeconds: 5 });
    // A backup restored on a second Mac carries the same token.
    const first = remote({ endpoint, serverKey, token });
    const second = remote({ endpoint, serverKey, token });
    await Promise.all([
      first.transcribe(request(audio(RATE * 2), "a")),
      second.transcribe(request(audio(RATE * 2), "b")),
    ]);
    expect(calls).toBe(2);
    expect(clients.quota(id)).toMatchObject({ usedSeconds: 4, limitSeconds: 5 });
    // What one Mac has in flight counts for the other: 4 + 2 is past 5.
    await expect(second.transcribe(request(audio(RATE * 2), "c"))).rejects.toMatchObject({
      code: "quota_exhausted",
    });
  });

  it("admits no two requests at once on the same hours", async () => {
    const { endpoint, serverKey, clients } = await serve(async (asked) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return heard(asked);
    });
    const { id, token } = clients.add("beta", "pipelined", { plan: "trial", limitSeconds: 5 });
    const results = await Promise.allSettled([
      remote({ endpoint, serverKey, token }).transcribe(request(audio(RATE * 4), "a")),
      remote({ endpoint, serverKey, token }).transcribe(request(audio(RATE * 4), "b")),
    ]);
    expect(results.map((result) => result.status).toSorted()).toEqual(["fulfilled", "rejected"]);
    expect(clients.quota(id)).toMatchObject({ usedSeconds: 4 });
  });

  it("lets a Mac give back a trial it never used, and nothing more", async () => {
    const { endpoint, serverKey, clients } = await serve();
    const unused = clients.add("beta", "trial", { plan: "trial" });
    await leavePlace({ endpoint, serverKey, token: unused.token });
    expect(clients.has(unused.id)).toBe(false);
    const used = clients.add("beta", "trial", { plan: "trial" });
    clients.charge(used.id, 1);
    await expect(leavePlace({ endpoint, serverKey, token: used.token })).rejects.toMatchObject({
      refusal: "bad_request",
    });
    expect(clients.has(used.id)).toBe(true);
  });

  it("runs a cumulative trial even when open beta is closed, never resets next month, and refuses leave and top-up", async () => {
    let at = Date.now();
    const { endpoint, serverKey, clients } = await serve(undefined, { now: () => at });
    const { id, token } = clients.add("beta", "wave1-trial", { plan: "trial", limitSeconds: 3 });
    const link: ServerLink = { endpoint, serverKey, token };
    const engine = remote(link);

    expect(await readQuota(link, { now: () => at })).toEqual({
      plan: "trial",
      period: "total",
      usedSeconds: 0,
      limitSeconds: 3,
      extraSeconds: 0,
    });
    expect(clients.topUp(id, 3_600)).toEqual({ ok: false, reason: "unsupported-plan" });
    await engine.transcribe(request(audio(RATE * 2)));
    expect(await readQuota(link, { now: () => at })).toEqual({
      plan: "trial",
      period: "total",
      usedSeconds: 2,
      limitSeconds: 3,
      extraSeconds: 0,
    });
    // Asking for 2 more seconds exceeds the 1 second remaining in the trial.
    await expect(engine.transcribe(request(audio(RATE * 2)))).rejects.toMatchObject({
      code: "quota_exhausted",
    });
    // Invited plans refuse `leave` so a client cannot delete its plan on the server.
    await expect(leavePlace(link, { now: () => at })).rejects.toMatchObject({
      refusal: "bad_request",
    });
    expect(clients.has(id)).toBe(true);
    // Next month: trial usage stays cumulative and does not reset.
    at += 40 * 24 * 3_600_000;
    expect(await readQuota(link, { now: () => at })).toEqual({
      plan: "trial",
      period: "total",
      usedSeconds: 2,
      limitSeconds: 3,
      extraSeconds: 0,
    });
    expect(clients.quota(id)).toMatchObject({ plan: "trial", usedSeconds: 2, limitSeconds: 3 });
  });

  it("upgrades a trial token to cloud in place, keeps clients/ CLI-only when spending top-ups, and persists top-ups across months", async () => {
    let at = Date.now();
    const { endpoint, serverKey, clients } = await serve(undefined, { now: () => at });
    const { id, token } = clients.add("beta", "wave1-001", { plan: "trial", limitSeconds: 2 });
    const link: ServerLink = { endpoint, serverKey, token };
    const engine = remote(link);

    await engine.transcribe(request(audio(RATE * 2)));
    await expect(engine.transcribe(request(audio(RATE)))).rejects.toMatchObject({
      code: "quota_exhausted",
    });

    // Upgrade keeps the same token and starts a fresh monthly allowance.
    expect(clients.setPlan(id, "cloud", { limitSeconds: 3 })).toEqual({ ok: true });
    // Downgrading back to trial is refused.
    expect(clients.setPlan(id, "trial")).toEqual({ ok: false, reason: "downgrade" });
    expect(clients.topUp(id, 4)).toEqual({ ok: true, remainingSeconds: 4 });
    const clientFilePath = join(state, "clients", `${id}.json`);
    const clientBeforeCharge = readFileSync(clientFilePath, "utf8");

    expect(await readQuota(link, { now: () => at })).toEqual({
      plan: "cloud",
      period: "month",
      usedSeconds: 0,
      limitSeconds: 3,
      extraSeconds: 4,
    });

    // 2 s uses monthly allowance; next 3 s finishes monthly (1 s) and takes 2 s from top-ups.
    await engine.transcribe(request(audio(RATE * 2)));
    await engine.transcribe(request(audio(RATE * 3)));
    // `charge` never rewrites `clients/<id>.json` (extraSpent lives in `usage/`).
    expect(readFileSync(clientFilePath, "utf8")).toBe(clientBeforeCharge);
    expect(await readQuota(link, { now: () => at })).toEqual({
      plan: "cloud",
      period: "month",
      usedSeconds: 3,
      limitSeconds: 3,
      extraSeconds: 2,
    });

    // Exhaust the remaining 2 s of top-up, then verify quota refusal once top-ups run out.
    await engine.transcribe(request(audio(RATE * 2)));
    await expect(engine.transcribe(request(audio(RATE)))).rejects.toMatchObject({
      code: "quota_exhausted",
    });

    // Add another top-up, then roll over to next month: monthly resets to 0, top-up stays intact.
    expect(clients.topUp(id, 5)).toEqual({ ok: true, remainingSeconds: 5 });
    at += 40 * 24 * 3_600_000;
    expect(await readQuota(link, { now: () => at })).toEqual({
      plan: "cloud",
      period: "month",
      usedSeconds: 0,
      limitSeconds: 3,
      extraSeconds: 5,
    });
    // `leave` is also refused on paid monthly plans so top-ups can never be deleted by a click.
    await expect(leavePlace(link, { now: () => at })).rejects.toMatchObject({
      refusal: "bad_request",
    });
    expect(clients.has(id)).toBe(true);
  });

  it("reads 0.9.0 client and usage files and keeps own/beta usage files minimal", () => {
    const at = Date.UTC(2026, 10, 26);
    const clients = new ClientStore(state, () => at);
    const ownToken = Buffer.alloc(32, 4).toString("base64url");
    const ownId = createHash("sha256").update(ownToken).digest("hex");
    const betaToken = Buffer.alloc(32, 5).toString("base64url");
    const betaId = createHash("sha256").update(betaToken).digest("hex");
    writeFileSync(
      join(state, "clients", `${ownId}.json`),
      JSON.stringify({ kind: "own", name: "mac", createdAt: at }),
    );
    writeFileSync(
      join(state, "usage", `${ownId}.json`),
      JSON.stringify({ lastUsedAt: at, month: "2026-11", seconds: 12 }),
    );
    writeFileSync(
      join(state, "clients", `${betaId}.json`),
      JSON.stringify({ kind: "beta", name: "beta", createdAt: at }),
    );
    writeFileSync(
      join(state, "usage", `${betaId}.json`),
      JSON.stringify({ lastUsedAt: at, month: "2026-11", seconds: 30 }),
    );

    expect(clients.find(ownToken)?.client).toEqual({ kind: "own", name: "mac", createdAt: at });
    expect(clients.quota(ownId)).toEqual({
      plan: "own",
      period: "unlimited",
      usedSeconds: 12,
      limitSeconds: null,
      extraSeconds: 0,
    });
    expect(clients.quota(betaId, 1_000)).toEqual({
      plan: "beta",
      period: "month",
      usedSeconds: 30,
      limitSeconds: 1_000,
      extraSeconds: 0,
    });

    clients.charge(ownId, 5);
    clients.charge(betaId, 10, 1_000);
    // Neither `own` nor plain `beta` gains `totalSeconds` or `extraSpent`.
    expect(JSON.parse(readFileSync(join(state, "usage", `${ownId}.json`), "utf8"))).toEqual({
      lastUsedAt: at,
      month: "2026-11",
      seconds: 17,
    });
    expect(JSON.parse(readFileSync(join(state, "usage", `${betaId}.json`), "utf8"))).toEqual({
      lastUsedAt: at,
      month: "2026-11",
      seconds: 40,
    });
  });

  it("uses 60 min trial, 40 h monthly cloud and 10 h top-up defaults, and protects invited clients from beta eviction", () => {
    let at = Date.UTC(2026, 10, 26);
    const clients = new ClientStore(state, () => at);
    const trial = clients.add("beta", "t", { plan: "trial" });
    const cloud = clients.add("beta", "c", { plan: "cloud" });
    expect(clients.quota(trial.id)).toMatchObject({ limitSeconds: TRIAL_SECONDS, period: "total" });
    expect(clients.quota(cloud.id)).toMatchObject({
      limitSeconds: PLAN_MONTHLY_SECONDS,
      period: "month",
    });
    expect(TOPUP_SECONDS).toBe(10 * 3_600);

    // Open-beta claims neither count nor evict invited clients, even when idle past PLACE_IDLE_MS.
    const openPlace = clients.claim(1);
    expect(openPlace).not.toBeNull();
    at += PLACE_IDLE_MS + 1;
    expect(clients.claim(1)).not.toBeNull();
    expect(clients.has(trial.id)).toBe(true);
    expect(clients.has(cloud.id)).toBe(true);
    expect(clients.find(openPlace!)).toBeNull();
  });

  it("runs CLI commands for add, list, set-plan, topup, and rejects invalid options", async () => {
    const cli = async (args: string[]) => {
      const stdout: string[] = [];
      const stderr: string[] = [];
      const code = await runCli(args, {
        env: { SONDINE_COMPUTE_STATE: state },
        out: (line) => stdout.push(line),
        err: (line) => stderr.push(line),
      });
      return { code, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
    };

    const added = await cli([
      "add",
      "wave1-001",
      "--endpoint",
      "https://cloud.sondine.app",
      "--plan",
      "trial",
    ]);
    expect(added.code).toBe(0);
    expect(parseServerLink(added.stdout)).not.toBeNull();

    const listed = await cli(["list"]);
    expect(listed.code).toBe(0);
    expect(listed.stdout).toContain("trial");
    expect(listed.stdout).toContain("0.00/1.0 h");
    const id = listed.stdout.split(/\s+/u)[0]!;

    // Top-up on trial is refused.
    expect((await cli(["topup", id, "--hours", "10"])).code).toBe(1);
    // --hours on unlimited own plan is refused.
    expect(
      (
        await cli([
          "add",
          "my-mac",
          "--endpoint",
          "http://127.0.0.1:8443",
          "--plan",
          "own",
          "--hours",
          "5",
        ])
      ).code,
    ).toBe(1);

    const upgraded = await cli(["set-plan", id, "cloud"]);
    expect(upgraded.code).toBe(0);
    expect(upgraded.stdout).toContain("cloud  40.0 h");
    // Downgrade to trial is refused.
    expect((await cli(["set-plan", id, "trial"])).code).toBe(1);

    const top1 = await cli(["topup", id, "--hours", "10"]);
    expect(top1.code).toBe(0);
    expect(top1.stdout).toContain("+10.0 h top-up (10.0 h left)");
    const top2 = await cli(["topup", id, "--minutes", "30"]);
    expect(top2.code).toBe(0);
    expect(top2.stdout).toContain("+0.5 h top-up (10.5 h left)");
    expect((await cli(["list"])).stdout).toContain("0.00/40.0 h (+10.5 h)");
    expect((await cli(["remove", id])).code).toBe(0);
    expect((await cli(["list"])).stdout).toBe("");
  });
});

describe("dicow compute engine", () => {
  it("serves DiCoW transcripts transparently to unmodified clients", async () => {
    const dicowRuntime = `${DICOW_RUNTIME.name} ${DICOW_RUNTIME.version}`;
    const { link } = await serve(async (req) => {
      const base = heard(req, "bonjour dicow");
      return {
        ...base,
        provenance: { ...base.provenance, runtime: dicowRuntime },
      };
    });
    const mac = link("mac-dicow");

    const client = createRemoteAsrEngine({ link: mac, locality: "own" });
    const result = await client.transcribe({
      id: "dicow-1",
      samples: new Int16Array(RATE),
      sampleRate: 16_000,
      speakers: true,
      timestamps: true,
    });
    expect(result.text).toBe("bonjour dicow");
    expect(result.provenance.runtime).toBe(`sondine-compute, ${dicowRuntime}`);
  });

  const dicow: ServerEngine = {
    id: DICOW_MANIFEST.id,
    version: DICOW_MANIFEST.version,
    modelSha256: DICOW_MODEL_SHA256,
    maxRequestSeconds: DICOW_CAPABILITIES.maxRequestSeconds,
  };

  it("names the engine that ran, and the Mac records it", async () => {
    const { link } = await serve(undefined, { engine: dicow });
    const mac = link();
    await expect(listEngines(mac)).resolves.toEqual([
      { id: dicow.id, version: dicow.version, modelSha256: dicow.modelSha256 },
    ]);
    // A Mac from before ADR 066 checks Nemotron's names in the greeting.
    await expect(hello(mac)).resolves.toMatchObject({
      modelSha256: NEMOTRON_ARTIFACT.sha256,
      engineVersion: NEMOTRON_MANIFEST.version,
    });
    const result = await remote(mac).transcribe(request(audio(RATE)));
    expect(result.provenance).toMatchObject({
      engineId: `${DICOW_MANIFEST.id}:own`,
      engineVersion: DICOW_MANIFEST.version,
      modelSha256: DICOW_MODEL_SHA256,
    });
  });

  it("spaces a mark DiCoW glued to the next word, as on this Mac; Nemotron's text as sent", async () => {
    const glued = async (request: AsrRequest) => heard(request, "jeudi,on");
    const fromDicow = await serve(glued, { engine: dicow });
    const spaced = await remote(fromDicow.link()).transcribe(request(audio(RATE)));
    expect(spaced.text).toBe("jeudi, on");
    expect(spaced.segments[0]?.tokens).toEqual([
      { startSec: 0, endSec: 0.375, text: "jeudi," },
      { startSec: 0.375, endSec: 0.5, text: " on" },
    ]);
    const fromNemotron = await serve(glued);
    const kept = await remote(fromNemotron.link()).transcribe(request(audio(RATE)));
    expect(kept.text).toBe("jeudi,on");
  });

  it("names Nemotron on a Nemotron server, as before", async () => {
    const { link } = await serve();
    const result = await remote(link()).transcribe(request(audio(RATE)));
    expect(result.provenance).toMatchObject({
      engineId: `${NEMOTRON_MANIFEST.id}:own`,
      engineVersion: NEMOTRON_MANIFEST.version,
      modelSha256: NEMOTRON_ARTIFACT.sha256,
    });
  });

  it("asks again when the engine changed between the two messages", async () => {
    // Read at each request: the test changes it under the server.
    const served: { -readonly [K in keyof ServerEngine]: ServerEngine[K] } = { ...dicow };
    const { link } = await serve(undefined, { engine: served });
    let opens = 0;
    const switching: Fetch = (url, init) => {
      // The second first message is the job, named after DiCoW.
      if (url.endsWith("/v1/open") && ++opens === 2) Object.assign(served, NEMOTRON_SERVED);
      return fetch(url, init);
    };
    const result = await remote(link(), { fetch: switching }).transcribe(request(audio(RATE)));
    expect(opens).toBe(4);
    expect(result.provenance).toMatchObject({
      engineId: `${NEMOTRON_MANIFEST.id}:own`,
      modelSha256: NEMOTRON_ARTIFACT.sha256,
    });
  });

  it("says why the worker refused, in a word of its own", async () => {
    const logged: { event: string; [field: string]: unknown }[] = [];
    const { link } = await serve(
      async () => {
        throw new EngineError("rejected", "the worker refused: RuntimeError: someone said", {
          reason: "inference-failed",
        });
      },
      { engine: dicow, log: (event, fields) => logged.push({ event, ...fields }) },
    );
    const failure = await remote(link())
      .transcribe(request(audio(RATE)))
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "rejected", reason: "inference-failed" });
    expect(logged).toContainEqual({
      event: "failed",
      code: "rejected",
      reason: "inference-failed",
    });
    expect(JSON.stringify(logged)).not.toContain("someone said");
  });

  it("sends a request back later when the card was full", async () => {
    const logged: { event: string; [field: string]: unknown }[] = [];
    const { link, sessions } = await serve(
      async () => {
        throw new EngineError("rejected", "the card ran out of memory", { reason: "cuda-oom" });
      },
      { engine: dicow, log: (event, fields) => logged.push({ event, ...fields }) },
    );
    await expect(remote(link()).transcribe(request(audio(RATE)))).rejects.toMatchObject({
      code: "server_busy",
    });
    expect(logged).toContainEqual({ event: "failed", code: "rejected", reason: "cuda-oom" });
    await expect.poll(() => sessions.size).toBe(0);
  });

  it("goes on when it cannot write that it runs, on a full disk", () => {
    const clients = new ClientStore(state);
    expect(clients.beat()).toBe(true);
    expect(clients.serving()).toBe(true);
    // A directory in its place refuses the write, as a full disk does, for any user.
    clients.stopped();
    mkdirSync(join(state, "serving"));
    expect(clients.beat()).toBe(false);
    rmSync(join(state, "serving"), { recursive: true });
    expect(clients.beat()).toBe(true);
  });

  it("refuses an unknown SONDINE_COMPUTE_ENGINE value in the CLI", async () => {
    const stderr: string[] = [];
    const code = await runCli(["serve"], {
      env: { SONDINE_COMPUTE_STATE: state, SONDINE_COMPUTE_ENGINE: "unknown" },
      err: (line) => stderr.push(line),
    });
    expect(code).toBe(1);
    expect(stderr.join("\n")).toContain("nemotron, dicow, or both");
  });
});

describe("a link", () => {
  it("is read back as written, and nothing else is", () => {
    const link = {
      endpoint: "http://server.example.ts.net:8443",
      serverKey: generateKeyPair().publicKey.toString("base64url"),
      token: Buffer.alloc(32, 7).toString("base64url"),
    };
    expect(parseServerLink(` ${formatServerLink(link)}\n`)).toEqual(link);
    expect(parseServerLink("https://sondine.app")).toBeNull();
    expect(parseServerLink(formatServerLink({ ...link, endpoint: "file:///etc" }))).toBeNull();
    expect(parseServerLink(formatServerLink({ ...link, endpoint: "http://a@b" }))).toBeNull();
    expect(parseServerLink(formatServerLink({ ...link, token: "short" }))).toBeNull();
  });
});
