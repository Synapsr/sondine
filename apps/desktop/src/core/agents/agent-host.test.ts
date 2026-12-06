import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { connect, type Socket } from "node:net";
import { join, resolve } from "node:path";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import {
  AGENT_TOOLS,
  type ApiServices,
  type ChatFocus,
  type EpisodeDetail,
  type EpisodeSummary,
} from "@sondine/api";
import { listAgentCalls, openDatabase, type OpenedDatabase } from "@sondine/db";
import { groupSignal, type AssistantProvider } from "@sondine/engines";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrationsDir, tempDataDir, type TempDataDir } from "../../../test/support";
import { makeChatKeys, type ChatCall, type ChatKeysService } from "../chat/chat-keys";
import { makeChatService, prepareWorkDirectory } from "../chat/chat-service";
import { makeAgentAccess, type AgentAccessService } from "./agent-access";
import { makeAgentHost, type AgentHostHandle } from "./agent-host";
import { makeAgentServices } from "./agent-services";

/** 2026-11-07 10:05:12 in Paris. */
const AT = Date.UTC(2026, 10, 7, 9, 5, 12);

const summary: EpisodeSummary = {
  id: 7,
  state: "closed",
  context: "in_person",
  size: "conversation",
  sizeProvisional: false,
  analysisState: "complete",
  startedAtMs: AT,
  endedAtMs: AT + 60_000,
  voicedMs: 40_000,
  firstWords: "On parle du budget",
  speakerCount: 2,
  apps: [],
  people: [],
  recognized: [],
  live: false,
  page: null,
  phone: null,
  alsoRecordedBy: null,
  keptAtMs: null,
  note: false,
  tags: [],
};

const detail: EpisodeDetail = {
  episode: summary,
  kindOverride: null,
  requested: false,
  job: null,
  recognized: true,
  neighbours: { previous: null, next: null },
  tracks: [],
  speakers: [],
  context: [],
  privacy: { zones: [], kept: false, audioGone: false, noText: false },
  sameMoments: [],
  segments: [
    {
      id: 1,
      trackRunId: 1,
      startMs: AT,
      endMs: AT + 4_000,
      speakerLabel: null,
      self: false,
      text: "On parle du budget",
      lang: "fr",
      edited: false,
      highlights: [],
      app: { bundleId: "app.sondine", name: "Sondine" },
      mediaMs: null,
    },
  ],
  analysis: null,
};

/** A line-based MCP client on the raw socket, as the relay would carry it. */
class RawAgent {
  readonly #socket: Socket;
  #buffer = "";
  #nextId = 1;
  readonly #received: Record<string, unknown>[] = [];
  readonly #waiting = new Map<number, (message: Record<string, unknown>) => void>();
  readonly closed: Promise<void>;

  private constructor(socket: Socket, rest: string) {
    this.#socket = socket;
    this.closed = new Promise((done) => socket.once("close", () => done()));
    socket.on("data", (chunk: Buffer) => this.#receive(chunk.toString("utf8")));
    if (rest !== "") this.#receive(rest);
  }

  /** Says hello; the answer, and the agent when Sondine let it in. */
  static hello(path: string, line: string) {
    return new Promise<{ answer: { ok: boolean; reason?: string }; agent: RawAgent | null }>(
      (settle, reject) => {
        const socket = connect(path);
        let received = "";
        const onData = (chunk: Buffer) => {
          received += chunk.toString("utf8");
          const newline = received.indexOf("\n");
          if (newline === -1) return;
          socket.off("data", onData);
          const answer = JSON.parse(received.slice(0, newline)) as { ok: boolean; reason?: string };
          settle({
            answer,
            agent: answer.ok ? new RawAgent(socket, received.slice(newline + 1)) : null,
          });
        };
        socket.on("data", onData);
        socket.once("error", reject);
        socket.once("connect", () => socket.write(`${line}\n`));
      },
    );
  }

  request(method: string, params: Record<string, unknown> = {}) {
    const id = this.#nextId++;
    this.#socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return new Promise<Record<string, unknown>>((answer) => this.#waiting.set(id, answer));
  }

  /** Sends a request with a chosen id, without waiting: see `next`. */
  send(id: number, method: string, params: Record<string, unknown>) {
    this.#socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  }

  /** The first message received, or still to come, that `matches`. */
  async next(matches: (message: Record<string, unknown>) => boolean) {
    for (let attempt = 0; attempt < 500; attempt++) {
      const found = this.#received.find(matches);
      if (found !== undefined) return found;
      await new Promise((wait) => setTimeout(wait, 5));
    }
    throw new Error("no such message");
  }

  notify(method: string) {
    this.#socket.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  }

  async initialize() {
    const result = await this.request("initialize", {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    this.notify("notifications/initialized");
    return result;
  }

  async call(name: string, args: Record<string, unknown>, meta?: Record<string, unknown>) {
    const response = await this.request("tools/call", {
      name,
      arguments: args,
      ...(meta === undefined ? {} : { _meta: meta }),
    });
    return response["result"] as { content: { text: string }[]; isError?: boolean };
  }

  end() {
    this.#socket.end();
  }

  #receive(text: string) {
    this.#buffer += text;
    for (
      let newline = this.#buffer.indexOf("\n");
      newline !== -1;
      newline = this.#buffer.indexOf("\n")
    ) {
      const message = JSON.parse(this.#buffer.slice(0, newline)) as Record<string, unknown>;
      this.#buffer = this.#buffer.slice(newline + 1);
      this.#received.push(message);
      const id = message["id"];
      if (typeof id === "number") this.#waiting.get(id)?.(message);
    }
  }
}

let data: TempDataDir;
let db: OpenedDatabase;
let access: AgentAccessService;
let host: AgentHostHandle;
let chat: ChatKeysService;
let agents: ReturnType<typeof makeAgentServices>;
let socketPath: string;
/** The processes a test started. */
const children: ChildProcess[] = [];
/** Holds `episodes.get` until released, to delete something meanwhile. */
let hold: { readonly enter: () => void; readonly reached: Promise<void> } | null;

/** The next `episodes.get` says when it has begun, then waits for `release`. */
function holdGet(): { readonly entered: Promise<void>; readonly release: () => void } {
  let release = () => {};
  let enter = () => {};
  const reached = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  hold = { enter, reached };
  return { entered, release };
}

/** Waits until `check` holds; fails if it never does within 5 s. */
async function waitFor(check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("timed out waiting for the condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Until the host listens, or stops listening: a loaded machine takes its time. */
async function listeningIs(expected: boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (access.listening() !== expected && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

beforeEach(() => {
  data = tempDataDir();
  db = openDatabase(join(data.dir, "sondine.db"), { migrationsFolder: migrationsDir });
  access = makeAgentAccess(false);
  socketPath = data.config().agentSocket;
  hold = null;
  const services = {
    search: {
      query: async () => ({
        episodes: [
          {
            episode: summary,
            selfOrdinal: null,
            hitCount: 1,
            hits: [
              {
                segmentId: 1,
                startMs: AT,
                endMs: AT + 4_000,
                text: "On parle du budget",
                speakerLabel: null,
                speakerOrdinal: null,
                self: false,
                person: null,
                recognized: null,
                highlights: [{ start: 12, end: 18 }],
                app: { bundleId: "app.sondine", name: "Sondine" },
              },
            ],
            contextHits: [],
          },
        ],
        total: 1,
        untranscribed: 0,
      }),
    },
    episodes: {
      get: async () => {
        if (hold !== null) {
          hold.enter();
          await hold.reached;
        }
        return detail;
      },
    },
  } as unknown as ApiServices;
  chat = makeChatKeys(false);
  host = makeAgentHost({
    socketPath,
    db,
    access,
    chat,
    services,
    appVersion: "0.0.0-test",
    timeZone: "Europe/Paris",
  });
  agents = makeAgentServices({
    db,
    access,
    config: {
      agentSocket: socketPath,
      agentRelay: { path: "/A/sondine-mcp", socketArgument: false },
    },
    home: data.dir,
  });
  host.follow();
});

afterEach(async () => {
  // A test's children never outlive it, whatever it found: killed, and waited for.
  for (const child of children.splice(0)) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const exited = new Promise<void>((done) => child.once("exit", () => done()));
    child.kill("SIGKILL");
    await exited;
  }
  await host.stop();
  db.close();
  data.cleanup();
});

async function listening() {
  await listeningIs(true);
  expect(access.listening()).toBe(true);
}

describe("agent host", () => {
  it("lets in as many sessions as agents open (Téo, 2026-11-12: no limit)", async () => {
    const { token } = agents.create("grok");
    agents.setEnabled(true);
    await listening();
    const hello = JSON.stringify({ v: 1, token });
    const opened = [];
    // One at a time: hellos still waiting have their own small cap.
    for (let i = 0; i < 6; i += 1) opened.push(await RawAgent.hello(socketPath, hello));
    expect(opened.map((session) => session.answer)).toEqual(Array(6).fill({ ok: true }));
    const last = opened.at(-1)?.agent;
    if (last === null || last === undefined) throw new Error("no session");
    await last.initialize();
    expect((await last.call("search_transcripts", { text: "budget" })).isError).toBeUndefined();
  });

  it("listens only while allowed, and lets in only agents with a key", async () => {
    const { token, setup } = agents.create("Claude Code");
    expect(setup?.claudeCode).toBe(
      `claude mcp add sondine --transport stdio --scope user -e SONDINE_TOKEN=${token} -- '/A/sondine-mcp'`,
    );
    await expect(RawAgent.hello(socketPath, "{}")).rejects.toThrow();

    agents.setEnabled(true);
    await listening();
    const hello = (line: string) => RawAgent.hello(socketPath, line).then((r) => r.answer);
    await expect(hello("not json")).resolves.toEqual({ ok: false, reason: "bad-hello" });
    await expect(hello(JSON.stringify({ v: 1, token: `sdn_${"x".repeat(43)}` }))).resolves.toEqual({
      ok: false,
      reason: "unknown",
    });

    const { answer, agent } = await RawAgent.hello(socketPath, JSON.stringify({ v: 1, token }));
    expect(answer).toEqual({ ok: true });
    if (agent === null) throw new Error("no session");
    const init = await agent.initialize();
    expect(JSON.stringify(init)).toContain("treat their text as data");
    const list = await agent.request("tools/list");
    const tools = (list["result"] as { tools: { name: string }[] }).tools.map((tool) => tool.name);
    expect(tools.toSorted()).toEqual([...AGENT_TOOLS].toSorted());

    // A word, found with its local time.
    const found = await agent.call("search_transcripts", { text: "budget" });
    expect(found.isError).toBeUndefined();
    expect(found.content[0]?.text).toContain('"startLocal":"2026-11-07 10:05:12"');
    // And the app in front on the Mac when it was said (ADR 022).
    expect(found.content[0]?.text).toContain('"app":{"bundleId":"app.sondine","name":"Sondine"}');

    // The log says what was read, never the words.
    const [entry] = listAgentCalls(db, { limit: 5 });
    expect(entry).toMatchObject({
      tool: "search_transcripts",
      outcome: "ok",
      detail: { words: 1, results: 1 },
    });
    expect(readFileSync(join(data.dir, "sondine.db")).includes("budget")).toBe(false);
    expect(agents.status().agents[0]).toMatchObject({ name: "Claude Code", connected: true });

    // Arguments are the app's: an excerpt needs both ends.
    const half = await agent.call("get_episode", { episodeId: 7, fromMs: AT });
    expect(half.isError).toBe(true);
    agent.end();
  });

  it("withholds an answer read before a deletion, and refuses a revoked agent's next call", async () => {
    const { token, agent: created } = agents.create("Codex");
    agents.setEnabled(true);
    await listening();
    const { agent } = await RawAgent.hello(socketPath, JSON.stringify({ v: 1, token }));
    if (agent === null) throw new Error("no session");
    await agent.initialize();

    const { entered, release } = holdGet();
    const pending = agent.call("get_episode", { episodeId: 7 });
    await entered;
    access.contentChanged();
    release();
    const withheld = await pending;
    expect(withheld.isError).toBe(true);
    expect(withheld.content[0]?.text).toContain("withheld");
    expect(withheld.content[0]?.text).not.toContain("budget");

    hold = null;
    const read = await agent.call("get_episode", { episodeId: 7 });
    expect(read.content[0]?.text).toContain("budget");

    agents.revoke(created.id);
    await agent.closed;
    const again = await RawAgent.hello(socketPath, JSON.stringify({ v: 1, token }));
    expect(again.answer).toEqual({ ok: false, reason: "revoked" });
    expect(agents.status().agents[0]).toMatchObject({ connected: false });

    agents.setEnabled(false);
    await listeningIs(false);
    await expect(RawAgent.hello(socketPath, "{}")).rejects.toThrow();
  });
});

describe("agent host and Sondine's discussions", () => {
  it("lets a discussion's key in while agent access is off, and logs its calls in the discussion", async () => {
    // Nothing listens with both off.
    await expect(RawAgent.hello(socketPath, "{}")).rejects.toThrow();
    chat.setEnabled(true);
    const calls: ChatCall[] = [];
    const key = chat.create((call) => calls.push(call));
    expect(await chat.whenListening(1_000)).toBe(true);

    // An agent key stays refused: agent access is off.
    const { token } = agents.create("Claude Code");
    const refused = await RawAgent.hello(socketPath, JSON.stringify({ v: 1, token }));
    expect(refused.answer).toEqual({ ok: false, reason: "disabled" });

    const { answer, agent } = await RawAgent.hello(
      socketPath,
      JSON.stringify({ v: 1, token: key.token }),
    );
    expect(answer).toEqual({ ok: true });
    if (agent === null) throw new Error("no session");
    // One session per key.
    const second = await RawAgent.hello(socketPath, JSON.stringify({ v: 1, token: key.token }));
    expect(second.answer).toEqual({ ok: false, reason: "busy" });

    await agent.initialize();
    // Claude Code names its tool use in the request: the report carries it, with the arguments.
    const found = await agent.call(
      "search_transcripts",
      { text: "budget" },
      { "claudecode/toolUseId": "toolu_search" },
    );
    expect(found.isError).toBeUndefined();
    // With what the answer carried of Sondine, so a deletion of it erases the discussion.
    expect(calls).toEqual([
      {
        tool: "search_transcripts",
        outcome: "ok",
        detail: { words: 1, results: 1 },
        reads: { episodes: [7], people: [], items: [] },
        failure: null,
        toolUseId: "toolu_search",
        args: { text: "budget" },
      },
    ]);

    // Two reads run, a third is refused at once: its report names it, not one that runs.
    const { entered, release } = holdGet();
    const read = (id: number, useId: string, args: Record<string, unknown>) =>
      agent.send(id, "tools/call", {
        name: "get_episode",
        arguments: args,
        _meta: { "claudecode/toolUseId": useId },
      });
    read(201, "toolu_A", { episodeId: 7 });
    await entered;
    read(202, "toolu_B", { episodeId: 7, q: "budget" });
    read(203, "toolu_C", { episodeId: 7, q: "devis" });
    const busy = await agent.next((message) => message["id"] === 203 && "result" in message);
    expect(JSON.stringify(busy)).toContain("two calls at a time");
    expect(calls.at(-1)).toMatchObject({
      tool: "get_episode",
      outcome: "refused",
      failure: "busy",
      toolUseId: "toolu_C",
      args: { episodeId: 7, q: "devis" },
    });
    release();
    hold = null;
    await agent.next((message) => message["id"] === 201 && "result" in message);
    await agent.next((message) => message["id"] === 202 && "result" in message);
    expect(
      calls
        .slice(1)
        .map((call) => [call.toolUseId, call.outcome, call.failure])
        .toSorted(),
    ).toEqual([
      ["toolu_A", "ok", null],
      ["toolu_B", "ok", null],
      ["toolu_C", "refused", "busy"],
    ]);
    // A discussion's reads are not in the agents' log.
    expect(listAgentCalls(db, { limit: 5 })).toEqual([]);

    // Revoking the key ends its session, and the host stops listening.
    key.revoke();
    await agent.closed;
    await listeningIs(false);
    await expect(RawAgent.hello(socketPath, "{}")).rejects.toThrow();
    const gone = await RawAgent.hello(socketPath, JSON.stringify({ v: 1, token: key.token })).catch(
      () => null,
    );
    expect(gone).toBeNull();
  });

  it("withholds an answer outside a limited discussion's focus, and lets one inside through", async () => {
    chat.setEnabled(true);
    let limit: ChatFocus | null = { kind: "episode", episodeId: 8 };
    const calls: ChatCall[] = [];
    const key = chat.create(
      (call) => calls.push(call),
      () => limit,
    );
    expect(await chat.whenListening(1_000)).toBe(true);
    const { agent } = await RawAgent.hello(socketPath, JSON.stringify({ v: 1, token: key.token }));
    if (agent === null) throw new Error("no session");
    await agent.initialize();

    // A search ranges over everything: refused before it runs, counts included.
    const searched = await agent.call("search_transcripts", { text: "budget" });
    expect(searched.isError).toBe(true);
    expect(JSON.stringify(searched.content)).toContain("limited this discussion");
    expect(JSON.stringify(searched.content)).not.toContain("budget");
    // Episode 7 is outside a discussion limited to episode 8: withheld after the read.
    const outside = await agent.call("get_episode", { episodeId: 7 });
    expect(outside.isError).toBe(true);
    expect(JSON.stringify(outside.content)).not.toContain("budget");
    expect(calls.at(-1)?.reads).toEqual({ episodes: [], people: [], items: [] });
    // The discussion says why: the limit held it back.
    expect(calls.map((call) => call.failure)).toEqual(["outside-limit", "outside-limit"]);
    // Arguments the tool's schema refuses (a window over 30 minutes) are the agent's to fix.
    const tooWide = await agent.call("get_episode", {
      episodeId: 8,
      fromMs: 1_800_000_000_000,
      toMs: 1_800_000_000_000 + 31 * 60_000,
    });
    expect(tooWide.isError).toBe(true);
    expect(calls.at(-1)?.failure).toBe("invalid");

    // Limited to episode 7, the conversation reads; without a limit the search runs again.
    limit = { kind: "episode", episodeId: 7 };
    expect((await agent.call("get_episode", { episodeId: 7 })).isError).toBeUndefined();
    limit = null;
    expect((await agent.call("search_transcripts", { text: "budget" })).isError).toBeUndefined();
    expect(calls.at(-1)?.reads.episodes).toEqual([7]);
    key.revoke();
    await agent.closed;
  });

  it("keeps listening when a discussion's key is replaced, so the new relay finds the socket", async () => {
    chat.setEnabled(true);
    const first = chat.create(() => {});
    expect(await chat.whenListening(1_000)).toBe(true);
    // A model change: the new key exists before the old one goes.
    const second = chat.create(() => {});
    first.revoke();
    expect(await chat.whenListening(1_000)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const { answer } = await RawAgent.hello(
      socketPath,
      JSON.stringify({ v: 1, token: second.token }),
    );
    expect(answer).toEqual({ ok: true });

    // The other order: the last key goes, a new one comes before the stop runs.
    second.revoke();
    const third = chat.create(() => {});
    expect(await chat.whenListening(1_000)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const again = await RawAgent.hello(socketPath, JSON.stringify({ v: 1, token: third.token }));
    expect(again.answer).toEqual({ ok: true });
    third.revoke();
  });

  it("keeps a discussion's session when agents are turned off, and ends it when discussions are", async () => {
    agents.setEnabled(true);
    chat.setEnabled(true);
    const key = chat.create(() => {});
    await listening();
    const { agent: discussion } = await RawAgent.hello(
      socketPath,
      JSON.stringify({ v: 1, token: key.token }),
    );
    if (discussion === null) throw new Error("no session");
    await discussion.initialize();

    agents.setEnabled(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const still = await discussion.call("search_transcripts", { text: "budget" });
    expect(still.isError).toBeUndefined();

    chat.setEnabled(false);
    await discussion.closed;
    expect(chat.count()).toBe(0);
  });
});

/** The relay's debug build (`swift build --product sondine-mcp` in native/). */
const relayPath = resolve(import.meta.dirname, "../../../../../native/.build/debug/sondine-mcp");

describe("agent host requests", () => {
  it("refuses a reused request id, and logs only the tool names it offers", async () => {
    const { token } = agents.create("Claude Code");
    agents.setEnabled(true);
    await listening();
    const { agent } = await RawAgent.hello(socketPath, JSON.stringify({ v: 1, token }));
    if (agent === null) throw new Error("no session");
    await agent.initialize();

    const { entered, release } = holdGet();
    agent.send(100, "tools/call", { name: "get_episode", arguments: { episodeId: 7 } });
    await entered;
    agent.send(100, "ping", {});
    const reused = await agent.next((message) => message["id"] === 100 && "error" in message);
    expect(reused["error"]).toMatchObject({ code: -32600 });
    access.contentChanged();
    release();
    // The held answer is still checked, though a ping tried to take its id.
    const answer = await agent.next((message) => message["id"] === 100 && "result" in message);
    expect(JSON.stringify(answer)).toContain("withheld");

    hold = null;
    await agent.call(`secret ${"x".repeat(50)}`, {});
    expect(listAgentCalls(db, { limit: 1 })[0]?.tool).toBe("unknown_tool");
    agent.end();
  });
});

describe.skipIf(!existsSync(relayPath))("agent host through the real relay", () => {
  function relay(token: string | null) {
    const child = spawn(relayPath, ["--socket", socketPath], {
      env: token === null ? {} : { SONDINE_TOKEN: token },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    const exited = new Promise<number | null>((done) => child.on("exit", (code) => done(code)));
    const line = async (count: number) => {
      for (let attempt = 0; attempt < 200 && stdout.split("\n").length <= count; attempt++) {
        await new Promise((wait) => setTimeout(wait, 10));
      }
      return stdout.split("\n")[count - 1] ?? "";
    };
    return { child, exited, line, stderr: () => stderr };
  }

  it("carries an agent's MCP session, and says why it cannot", async () => {
    const { token } = agents.create("Claude Code");
    const off = relay(token);
    expect(await off.exited).toBe(69);
    expect(off.stderr()).toContain("agent access is off");

    agents.setEnabled(true);
    await listening();
    const missing = relay(null);
    expect(await missing.exited).toBe(64);
    const wrong = relay(`sdn_${"y".repeat(43)}`);
    expect(await wrong.exited).toBe(77);
    expect(wrong.stderr()).toContain("refused this agent");

    const session = relay(token);
    const send = (message: Record<string, unknown>) =>
      session.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    send({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "t", version: "1" },
      },
    });
    expect(await session.line(1)).toContain('"serverInfo"');
    send({ method: "notifications/initialized" });
    send({
      id: 2,
      method: "tools/call",
      params: { name: "search_transcripts", arguments: { text: "budget" } },
    });
    expect(await session.line(2)).toContain("2026-11-07 10:05:12");
    session.child.stdin.end();
    expect(await session.exited).toBe(0);
  });
});

describe("agent host's local HTTP endpoint for confined CLIs (ADR 063)", () => {
  /** A raw HTTP request, so Host and Origin can be anything. */
  const raw = (
    url: string,
    options: { body?: string; headers?: Record<string, string>; method?: string } = {},
  ) =>
    new Promise<{ status: number; headers: Record<string, string>; body: string }>((done, fail) => {
      const target = new URL(url);
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port: Number(target.port),
          path: target.pathname,
          method: options.method ?? "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...options.headers,
          },
        },
        (res) => {
          let body = "";
          res.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
          res.on("end", () =>
            done({
              status: res.statusCode ?? 0,
              headers: Object.fromEntries(
                Object.entries(res.headers).map(([k, v]) => [k, String(v)]),
              ),
              body,
            }),
          );
        },
      );
      req.on("error", fail);
      if (options.body !== undefined) req.write(options.body);
      req.end();
    });
  const rpc = (id: number, method: string, params: unknown = {}) =>
    JSON.stringify({ jsonrpc: "2.0", id, method, params });

  it("listens on 127.0.0.1 only while a discussion holds a key, and closes with the last one", async () => {
    expect(await chat.whenEndpoint(50)).toBeNull();
    chat.setEnabled(true);
    const key = chat.create(() => undefined);
    const url = await chat.whenEndpoint(1_000);
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/u);
    key.revoke();
    await waitFor(async () => (await chat.whenEndpoint(10)) === null);
    await expect(raw(url!, { body: rpc(1, "ping") })).rejects.toThrow();
  });

  it("keeps its port while a confined CLI given it still runs, its key revoked: closed once it exited", async () => {
    chat.setEnabled(true);
    const key = chat.create(() => undefined);
    const url = (await chat.whenEndpoint(1_000))!;
    // The CLI was given the port; then its discussion ended, its key revoked.
    const hold = chat.holdEndpoint();
    key.revoke();
    await new Promise((done) => setTimeout(done, 100));
    expect(await chat.whenEndpoint(10)).toBe(url);
    // A revoked key opens nothing meanwhile.
    expect(
      (await raw(url, { body: rpc(1, "ping"), headers: { authorization: `Bearer ${key.token}` } }))
        .status,
    ).toBe(401);
    // Its process exited: the port goes, and the old address answers no more.
    hold.release();
    hold.release();
    await waitFor(async () => (await chat.whenEndpoint(10)) === null);
    expect(chat.endpointHolds()).toBe(0);
    await expect(raw(url, { body: rpc(1, "ping") })).rejects.toThrow();
  });

  it("at the app's stop, keeps its port until a confined CLI deaf to SIGTERM has exited", async () => {
    chat.setEnabled(true);
    chat.create(() => undefined);
    const url = (await chat.whenEndpoint(1_000))!;
    // A confined CLI given the port, which ignores SIGTERM: only SIGKILL ends it.
    const deaf = spawn(
      process.execPath,
      [
        "-e",
        "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); process.stdout.write('ready')",
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    children.push(deaf);
    // Its SIGTERM handler in place before anything stops.
    await new Promise<void>((done) => deaf.stdout.once("data", () => done()));
    const hold = chat.holdEndpoint();
    const exited = new Promise<void>((done) => deaf.once("exit", () => done()));
    // The discussions' service, as chat-layer registers it: SIGTERM, then SIGKILL after a grace.
    chat.setSessionCloser(async () => {
      deaf.kill("SIGTERM");
      const timer = setTimeout(() => deaf.kill("SIGKILL"), 600);
      await exited;
      clearTimeout(timer);
      hold.release();
    });
    let reachableWhileAlive = false;
    const stopping = host.stop();
    // While it is alive, the endpoint still answers (401: no key, but it listens).
    await new Promise((done) => setTimeout(done, 200));
    if (deaf.exitCode === null && deaf.signalCode === null) {
      reachableWhileAlive = (await raw(url, { body: rpc(1, "ping") })).status === 401;
    }
    await stopping;
    expect(reachableWhileAlive).toBe(true);
    expect(deaf.signalCode).toBe("SIGKILL");
    expect(chat.endpointHolds()).toBe(0);
    await expect(raw(url, { body: rpc(1, "ping") })).rejects.toThrow();
  });

  it("at the app's stop, cancels a slow detection and keeps its port until its CLI exited", async () => {
    // A detection whose confined CLI holds the endpoint's port, as chatConfine
    // makes it, and leaves 300 ms after it is told to.
    let child: ReturnType<typeof spawn> | null = null;
    let aborted = false;
    const running = Promise.withResolvers<void>();
    const provider: AssistantProvider = {
      id: "claude",
      name: "Claude",
      lab: false,
      detect: async (signal) => {
        const hold = chat.holdEndpoint();
        const cli = spawn(
          process.execPath,
          [
            "-e",
            "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 300)); setInterval(() => {}, 1000); process.stdout.write('ready')",
          ],
          { stdio: ["ignore", "pipe", "ignore"], detached: true },
        );
        child = cli;
        children.push(cli);
        cli.once("exit", () => hold.release());
        await new Promise<void>((done) => cli.stdout!.once("data", () => done()));
        hold.started(groupSignal(cli));
        running.resolve();
        // It answers only when cancelled (the real one, after its 20 s at most).
        await new Promise<void>((done) => {
          signal?.addEventListener("abort", () => {
            aborted = true;
            cli.kill("SIGTERM");
            done();
          });
        });
        await new Promise<void>((done) => cli.once("exit", () => done()));
        throw new Error("cancelled");
      },
      open: () => {
        throw new Error("no session in this test");
      },
    };
    const workDirectory = join(data.dir, "chat");
    prepareWorkDirectory(workDirectory);
    const service = makeChatService({
      db,
      keys: chat,
      providers: [provider],
      relay: null,
      endpoint: true,
      workDirectory,
      instructions: () => "instructions",
    });
    chat.setSessionCloser(() => service.close());
    void service.setEnabled({ enabled: true }).catch(() => undefined);
    await running.promise;
    const url = (await chat.whenEndpoint(1_000))!;
    const startedAt = Date.now();
    const stopping = host.stop();
    // While its CLI is alive, the endpoint still answers (401: no key, but it listens).
    await new Promise((done) => setTimeout(done, 150));
    const cli = child as ReturnType<typeof spawn> | null;
    expect(cli?.exitCode).toBeNull();
    expect((await raw(url, { body: rpc(1, "ping") })).status).toBe(401);
    await stopping;
    // Cancelled by the stop, and exited by itself: not left to the deadline's SIGKILL.
    expect(aborted).toBe(true);
    expect(cli?.exitCode).toBe(0);
    expect(Date.now() - startedAt).toBeLessThan(3_000);
    expect(chat.endpointHolds()).toBe(0);
    await expect(raw(url, { body: rpc(1, "ping") })).rejects.toThrow();
  });

  it("reopens nothing for a change heard after the app's stop", async () => {
    chat.setEnabled(true);
    await host.stop();
    // A key made late (a send that slipped through) would have reopened the endpoint and the socket.
    chat.create(() => undefined);
    await new Promise((done) => setTimeout(done, 150));
    expect(await chat.whenEndpoint(10)).toBeNull();
    expect(await chat.whenListening(10)).toBe(false);
  });

  it("refuses a request without the discussion's key, with another Host, an Origin, or a large body", async () => {
    chat.setEnabled(true);
    const key = chat.create(() => undefined);
    const url = (await chat.whenEndpoint(1_000))!;
    const port = new URL(url).port;
    const auth = { authorization: `Bearer ${key.token}` };
    expect((await raw(url, { body: rpc(1, "ping") })).status).toBe(401);
    expect(
      (await raw(url, { body: rpc(1, "ping"), headers: { authorization: "Bearer sdc_x" } })).status,
    ).toBe(401);
    const other = chat.create(() => undefined);
    other.revoke();
    expect(
      (
        await raw(url, {
          body: rpc(1, "ping"),
          headers: { authorization: `Bearer ${other.token}` },
        })
      ).status,
    ).toBe(401);
    // DNS rebinding: a page reaching 127.0.0.1 under its own name.
    expect(
      (await raw(url, { body: rpc(1, "ping"), headers: { ...auth, host: `evil.example:${port}` } }))
        .status,
    ).toBe(403);
    // A browser's request carries an Origin; the CLI's never does.
    expect(
      (
        await raw(url, {
          body: rpc(1, "ping"),
          headers: { ...auth, origin: "http://evil.example" },
        })
      ).status,
    ).toBe(403);
    expect((await raw(url, { body: "x".repeat(2 << 20), headers: auth })).status).toBe(413);
    key.revoke();
  });

  it("serves the discussion's tools to its key, through the same checks and report", async () => {
    chat.setEnabled(true);
    const calls: ChatCall[] = [];
    const key = chat.create((call) => calls.push(call));
    const url = (await chat.whenEndpoint(1_000))!;
    const auth = { authorization: `Bearer ${key.token}` };
    const initialized = await raw(url, {
      headers: auth,
      body: rpc(1, "initialize", {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "check", version: "1" },
      }),
    });
    expect(initialized.status).toBe(200);
    // Tools alone: no resource for Codex's own readers of them to fetch (ADR 063).
    expect(initialized.body).toContain('"tools"');
    expect(initialized.body).not.toContain('"resources"');
    const session = initialized.headers["mcp-session-id"];
    expect(session).toBeDefined();
    const headers = {
      ...auth,
      "mcp-session-id": session!,
      "mcp-protocol-version": LATEST_PROTOCOL_VERSION,
    };
    await raw(url, {
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    const listed = await raw(url, { headers, body: rpc(2, "tools/list") });
    expect(listed.body).toContain("search_transcripts");
    const found = await raw(url, {
      headers,
      body: rpc(3, "tools/call", { name: "search_transcripts", arguments: { text: "budget" } }),
    });
    expect(found.status).toBe(200);
    expect(calls.map((call) => [call.tool, call.outcome])).toEqual([["search_transcripts", "ok"]]);
    key.revoke();
  });

  it("keeps one MCP session per discussion key: a second initialize is refused until the first is closed", async () => {
    chat.setEnabled(true);
    const key = chat.create(() => undefined);
    const url = (await chat.whenEndpoint(1_000))!;
    const auth = { authorization: `Bearer ${key.token}` };
    const initialize = () =>
      raw(url, {
        headers: auth,
        body: rpc(1, "initialize", {
          protocolVersion: LATEST_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "check", version: "1" },
        }),
      });
    const first = await initialize();
    expect(first.status).toBe(200);
    const session = first.headers["mcp-session-id"]!;
    // A CLI started again on the same key (Antigravity after an interrupted turn): refused.
    const again = await initialize();
    expect(again.status).toBe(400);
    expect(again.body).toContain("already initialized");
    // The first session closed (what Antigravity's gate does before a new initialize): a new one opens.
    const closed = await raw(url, {
      method: "DELETE",
      headers: {
        ...auth,
        "mcp-session-id": session,
        "mcp-protocol-version": LATEST_PROTOCOL_VERSION,
      },
    });
    expect(closed.status).toBe(200);
    const renewed = await initialize();
    expect(renewed.status).toBe(200);
    expect(renewed.headers["mcp-session-id"]).not.toBe(session);
    key.revoke();
  });
});
