import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ChatView } from "@sondine/api";
import {
  chatChoice,
  chatReadCount,
  listChatDiscussions,
  openDatabase,
  type OpenedDatabase,
} from "@sondine/db";
import type {
  AssistantListener,
  AssistantProvider,
  AssistantSessionOptions,
  AssistantStatus,
  McpServerConfig,
} from "@sondine/engines";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrationsDir, tempDataDir, type TempDataDir } from "../../../test/support";
import { makeChatKeys, type ChatKeysService } from "./chat-keys";
import {
  IDLE_SESSION_MS,
  makeChatService,
  MAX_LIVE_SESSIONS,
  prepareWorkDirectory,
  PROVIDERS_FRESH_MS,
  type ChatService,
} from "./chat-service";

// The discussion service against a scripted provider: what Téo sees, what
// the provider is given, and what ends when.

/** The session's key: in the relay's environment, or the endpoint's configuration. */
const sessionKey = (server: McpServerConfig): string =>
  server.kind === "http" ? server.key : (server.env["SONDINE_TOKEN"] ?? "");

const READY: AssistantStatus = {
  provider: "claude",
  name: "Claude",
  state: "ready",
  executable: "/A/claude",
  version: "2.1.400",
  home: "/Users/t/.claude",
  account: { email: "t@example.com", plan: "Claude Max", kind: "personal" },
  models: [
    {
      id: "default",
      name: "Default",
      description: null,
      efforts: ["low", "high"],
      defaultEffort: "high",
      isDefault: true,
      recommendation: null,
    },
    {
      id: "haiku",
      name: "Haiku",
      description: null,
      efforts: [],
      defaultEffort: null,
      isDefault: false,
      recommendation: null,
    },
  ],
  problem: null,
};

interface FakeSession {
  readonly options: AssistantSessionOptions;
  readonly listener: AssistantListener;
  readonly sent: string[];
  closed: boolean;
  interrupted: boolean;
}

let data: TempDataDir;
let db: OpenedDatabase;
let keys: ChatKeysService;
let service: ChatService;
let sessions: FakeSession[];
let detections: number;

/** When set, `open` throws (a CLI that cannot start). */
let openFails: boolean;

function fakeProvider(): AssistantProvider {
  return {
    id: "claude",
    name: "Claude",
    lab: false,
    detect: async () => {
      detections += 1;
      return READY;
    },
    open(options, listener) {
      if (openFails) throw new Error("spawn failed");
      const session: FakeSession = {
        options,
        listener,
        sent: [],
        closed: false,
        interrupted: false,
      };
      sessions.push(session);
      return {
        send: (text) => void session.sent.push(text),
        interrupt: () => {
          session.interrupted = true;
          listener({ type: "turn-ended", reason: "interrupted" });
        },
        close: async () => {
          session.closed = true;
        },
        running: () => false,
      };
    },
  };
}

beforeEach(() => {
  data = tempDataDir();
  db = openDatabase(join(data.dir, "sondine.db"), { migrationsFolder: migrationsDir });
  keys = makeChatKeys(false);
  // The host is not running in these tests: say the socket listens.
  keys.setListening(true);
  sessions = [];
  detections = 0;
  openFails = false;
  const workDirectory = join(data.dir, "chat");
  prepareWorkDirectory(workDirectory);
  service = makeChatService({
    db,
    keys,
    providers: [fakeProvider()],
    relay: { command: "/A/sondine-mcp", args: ["--socket", "/tmp/mcp.sock"] },
    workDirectory,
    instructions: () => "instructions",
  });
});

afterEach(async () => {
  await service.close();
  db.close();
  data.cleanup();
});

const choice = { provider: "claude" as const, model: "default", effort: "low" };

async function viewOf(discussionId: number | null): Promise<ChatView> {
  const controller = new AbortController();
  for await (const view of service.watch(discussionId, controller.signal)) {
    controller.abort();
    return view;
  }
  throw new Error("no view");
}

describe("chat service", () => {
  it("asks no CLI and refuses messages while discussions are off", async () => {
    expect(await service.status(undefined)).toEqual({
      enabled: false,
      available: [
        {
          id: "claude",
          name: "Claude",
          enabled: false,
          lab: false,
          journalAccepted: false,
          journalOnly: false,
        },
      ],
      providers: null,
      choice: null,
      canRead: true,
      journalAccepted: false,
      journalChoice: null,
      journalProvider: "claude",
      journalByProvider: false,
    });
    expect(detections).toBe(0);
    await expect(service.send({ discussionId: null, text: "Bonjour", choice })).rejects.toThrow(
      "Discussions are off.",
    );
  });

  it("keeps « Demander »'s default and the journal's model apart, only models the CLI offers (ADR 063)", async () => {
    await service.setEnabled({ enabled: true });
    const journal = await service.setJournalChoice({
      choice: { provider: "claude", model: "haiku", effort: "max" },
    });
    // Haiku takes no effort: its default.
    expect(journal.journalChoice).toEqual({ provider: "claude", model: "haiku", effort: null });
    expect(journal.choice).toBeNull();
    const ask = await service.setChoice({
      choice: { provider: "claude", model: "default", effort: "low" },
    });
    expect(ask.choice).toEqual({ provider: "claude", model: "default", effort: "low" });
    expect(ask.journalChoice?.model).toBe("haiku");
    await expect(
      service.setJournalChoice({ choice: { provider: "claude", model: "gone", effort: null } }),
    ).rejects.toThrow("This model is not offered any more.");
  });

  it("sends no message without a yes in ai.consent, whatever the switch says (ADR 063)", async () => {
    // The switch on (an older Sondine wrote it), and no yes anywhere.
    db.client
      .prepare(
        "INSERT INTO settings (key, value, updated_at_ms) VALUES ('chat.enabled', 'true', 1)",
      )
      .run();
    keys.setEnabled(true);
    await expect(service.send({ discussionId: null, text: "Bonjour", choice })).rejects.toThrow(
      "Say yes to what leaves",
    );
    expect(sessions).toHaveLength(0);
    expect((await service.status(undefined)).journalAccepted).toBe(false);
    // The yes, through the dialog: it goes.
    await service.setEnabled({ enabled: true });
    await service.send({ discussionId: null, text: "Bonjour", choice });
    expect(sessions).toHaveLength(1);
  });

  it("sends nothing when the switch turned off while detection was answering, even without a relay", async () => {
    await service.close();
    let clock = 1_000_000;
    let release: () => void = () => {};
    let held = false;
    const slow = fakeProvider();
    const provider = {
      ...slow,
      detect: async () => {
        if (held) await new Promise<void>((resolve) => (release = resolve));
        return slow.detect();
      },
    };
    service = makeChatService({
      db,
      keys,
      providers: [provider],
      // No relay: no key is asked for, so nothing else would refuse.
      relay: null,
      workDirectory: join(data.dir, "chat"),
      instructions: () => "instructions",
      now: () => clock,
    });
    await service.setEnabled({ enabled: true });
    // The providers' answer is old: the message waits for a new one.
    clock += PROVIDERS_FRESH_MS + 1;
    held = true;
    const sending = service.send({ discussionId: null, text: "Bonjour", choice });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await service.setEnabled({ enabled: false });
    release();
    // Refused: the stale detection is asked again with nothing on, and the switch is off.
    await expect(sending).rejects.toThrow();
    expect(sessions).toHaveLength(0);
  });

  it("lists the other AI CLIs as they are, the absent ones only when they always show (ADR 063)", async () => {
    await service.close();
    service = makeChatService({
      db,
      keys,
      providers: [fakeProvider()],
      relay: null,
      workDirectory: join(data.dir, "chat"),
      instructions: () => "instructions",
      others: async () => [
        { id: "codex", always: true, executable: "/A/codex", version: "0.171.0", signedIn: true },
        { id: "antigravity", always: true, executable: null, version: null, signedIn: null },
        { id: "gemini", always: false, executable: "/A/gemini", version: "0.40.0", signedIn: null },
        { id: "cursor", always: true, executable: null, version: null, signedIn: null },
      ],
    });
    // Asked while Claude is off too: nothing of theirs is started beyond `--version`.
    expect(await service.others()).toEqual({
      providers: [
        { id: "codex", installed: true, version: "0.171.0", signedIn: true },
        { id: "antigravity", installed: false, version: null, signedIn: null },
        { id: "gemini", installed: true, version: "0.40.0", signedIn: null },
        { id: "cursor", installed: false, version: null, signedIn: null },
      ],
    });
    expect(sessions).toHaveLength(0);
  });

  it("detects a journal-only provider while it is on, and never opens a discussion with it (Codex, ADR 063)", async () => {
    await service.close();
    let started = 0;
    const codex: AssistantProvider = {
      ...fakeProvider(),
      id: "codex",
      name: "Codex",
      detect: async () => ({ ...READY, provider: "codex", name: "Codex" }),
      open: () => {
        started += 1;
        throw new Error("never");
      },
    };
    service = makeChatService({
      db,
      keys,
      providers: [fakeProvider(), codex],
      relay: null,
      workDirectory: join(data.dir, "chat"),
      instructions: () => "instructions",
      journalOnly: ["codex"],
    });
    const on = await service.setEnabled({ enabled: true, provider: "codex" });
    // Detected, offered for the journal; no discussion, no key.
    expect(on.enabled).toBe(false);
    expect(keys.enabled()).toBe(false);
    expect(on.available.find((one) => one.id === "codex")).toMatchObject({
      enabled: true,
      journalOnly: true,
    });
    expect(on.providers?.map((provider) => provider.id)).toEqual(["codex"]);
    const codexChoice = { provider: "codex" as const, model: "default", effort: "low" };
    expect((await service.setJournalChoice({ choice: codexChoice })).journalChoice).toMatchObject({
      provider: "codex",
    });
    await expect(
      service.send({ discussionId: null, text: "Bonjour", choice: codexChoice }),
    ).rejects.toThrow("This provider writes the journal only.");
    await expect(service.setChoice({ choice: codexChoice })).rejects.toThrow();
    expect(started).toBe(0);
    // Claude turned on too: discussions open, with Claude alone.
    expect((await service.setEnabled({ enabled: true, provider: "claude" })).enabled).toBe(true);
    await expect(
      service.send({ discussionId: null, text: "Bonjour", choice: codexChoice }),
    ).rejects.toThrow("This provider writes the journal only.");
    expect(started).toBe(0);
  });

  it("turns providers on one by one: a second one asked only when on, its sessions ended with it (ADR 063)", async () => {
    await service.close();
    const codexDetections: number[] = [];
    const claude = fakeProvider();
    const codex: AssistantProvider = {
      ...fakeProvider(),
      id: "codex",
      name: "Codex (labo)",
      lab: true,
      detect: async () => {
        codexDetections.push(1);
        return { ...READY, provider: "codex", name: "Codex (labo)" };
      },
    };
    service = makeChatService({
      db,
      keys,
      providers: [claude, codex],
      relay: null,
      workDirectory: join(data.dir, "chat"),
      instructions: () => "instructions",
    });
    // Codex alone: Claude is never asked.
    const on = await service.setEnabled({ enabled: true, provider: "codex" });
    expect(on.available).toEqual([
      {
        id: "claude",
        name: "Claude",
        enabled: false,
        lab: false,
        journalAccepted: false,
        journalOnly: false,
      },
      {
        id: "codex",
        name: "Codex (labo)",
        enabled: true,
        lab: true,
        journalAccepted: true,
        journalOnly: false,
      },
    ]);
    expect(on.providers?.map((provider) => provider.id)).toEqual(["codex"]);
    expect(detections).toBe(0);
    await expect(service.send({ discussionId: null, text: "Bonjour", choice })).rejects.toThrow(
      "Discussions are off.",
    );
    await service.send({
      discussionId: null,
      text: "Bonjour",
      choice: { provider: "codex", model: "default", effort: "low" },
    });
    expect(sessions).toHaveLength(1);
    // Codex off: its session ends, and nothing is on any more.
    const off = await service.setEnabled({ enabled: false, provider: "codex" });
    expect(off.enabled).toBe(false);
    expect(sessions[0]?.closed).toBe(true);
  });

  /** A service with Claude and « Codex (labo) », each a fake; Codex's detection can be held. */
  function twoProviders(options: { relay?: boolean; holdClaude?: () => Promise<void> } = {}) {
    const claude = fakeProvider();
    const codex: AssistantProvider = {
      ...fakeProvider(),
      id: "codex",
      name: "Codex (labo)",
      lab: true,
      detect: async () => ({ ...READY, provider: "codex", name: "Codex (labo)" }),
    };
    const held: AssistantProvider = {
      ...claude,
      detect: async () => {
        await options.holdClaude?.();
        return claude.detect();
      },
    };
    return makeChatService({
      db,
      keys,
      providers: [held, codex],
      relay: options.relay === true ? { command: "/A/sondine-mcp", args: [] } : null,
      workDirectory: join(data.dir, "chat"),
      instructions: () => "instructions",
    });
  }

  it("never replays a discussion to another provider than the one it was held with (ADR 063)", async () => {
    await service.close();
    service = twoProviders();
    await service.setEnabled({ enabled: true, provider: "codex" });
    const codexChoice = { provider: "codex" as const, model: "default", effort: "low" };
    const { discussionId } = await service.send({
      discussionId: null,
      text: "Un secret dit à Codex",
      choice: codexChoice,
    });
    // Later, Claude on: the same discussion sent to Claude is refused before anything is read.
    await service.setEnabled({ enabled: true, provider: "claude" });
    const before = sessions.length;
    await expect(service.send({ discussionId, text: "Et maintenant ?", choice })).rejects.toThrow(
      "another provider",
    );
    expect(sessions).toHaveLength(before);
    // The window is told the discussion's own provider, never Claude in its place.
    const view = await viewOf(discussionId);
    expect(view.discussion?.provider).toBe("codex");
  });

  it("reopened by a build that drives only Claude, a Codex discussion stays Codex's: never sent to Claude (ADR 063)", async () => {
    await service.close();
    service = twoProviders();
    await service.setEnabled({ enabled: true, provider: "codex" });
    const { discussionId } = await service.send({
      discussionId: null,
      text: "Un secret dit à Codex",
      choice: { provider: "codex", model: "default", effort: "low" },
    });
    await service.close();
    // Relaunched without the variable: Claude alone.
    service = makeChatService({
      db,
      keys,
      providers: [fakeProvider()],
      relay: null,
      workDirectory: join(data.dir, "chat"),
      instructions: () => "instructions",
    });
    await service.setEnabled({ enabled: true, provider: "claude" });
    // The window is told it was Codex's, so it starts a new discussion for Claude.
    expect((await viewOf(discussionId)).discussion?.provider).toBe("codex");
    const before = sessions.length;
    await expect(service.send({ discussionId, text: "Et maintenant ?", choice })).rejects.toThrow(
      "another provider",
    );
    expect(sessions).toHaveLength(before);
  });

  it("turning one provider off leaves the other's starting session alone (ADR 063)", async () => {
    await service.close();
    service = twoProviders({ relay: true });
    await service.setEnabled({ enabled: true, provider: "claude" });
    await service.setEnabled({ enabled: true, provider: "codex" });
    // Codex's session waits for the socket.
    keys.setListening(false);
    const sending = service.send({
      discussionId: null,
      text: "Bonjour",
      choice: { provider: "codex", model: "default", effort: "low" },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await service.setEnabled({ enabled: false, provider: "claude" });
    keys.setListening(true);
    await sending;
    await vi.waitFor(() => expect(sessions).toHaveLength(1));
    expect(sessions[0]?.closed).toBe(false);
  });

  it("never keeps a detection begun before a switch moved: both providers on are listed (ADR 063)", async () => {
    await service.close();
    const releases: (() => void)[] = [];
    let hold = false;
    service = twoProviders({
      holdClaude: () =>
        hold ? new Promise<void>((resolve) => void releases.push(resolve)) : Promise.resolve(),
    });
    await service.setEnabled({ enabled: true, provider: "claude" });
    // A refresh asks Claude alone, and waits.
    hold = true;
    const early = service.status({ refresh: true });
    await new Promise((resolve) => setTimeout(resolve, 10));
    // Codex turned on meanwhile: its own detection, Claude's still held.
    const turning = service.setEnabled({ enabled: true, provider: "codex" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    hold = false;
    for (const release of releases) release();
    await early;
    const after = await turning;
    expect(after.providers?.map((provider) => provider.id)).toEqual(["claude", "codex"]);
    // What is kept for the next five minutes is the same.
    const cached = await service.status(undefined);
    expect(cached.providers?.map((provider) => provider.id)).toEqual(["claude", "codex"]);
  });

  it("gives a confined CLI the local endpoint and its key, for its configuration on a descriptor, never the relay (ADR 063)", async () => {
    await service.close();
    service = makeChatService({
      db,
      keys,
      providers: [fakeProvider()],
      relay: { command: "/A/sondine-mcp", args: [] },
      endpoint: true,
      workDirectory: join(data.dir, "chat"),
      instructions: () => "instructions",
    });
    await service.setEnabled({ enabled: true });
    keys.setEndpoint("http://127.0.0.1:4321/mcp");
    await service.send({ discussionId: null, text: "Bonjour", choice });
    const server = sessions[0]?.options.tools?.server;
    expect(server).toMatchObject({
      kind: "http",
      name: "sondine",
      url: "http://127.0.0.1:4321/mcp",
    });
    expect(server === undefined ? undefined : sessionKey(server)).toMatch(/^sdc_/u);
  });

  it("carries the yes kept before ADR 063 at start: the discussion goes on, the journal waits for the names' yes", async () => {
    await service.close();
    db.client
      .prepare("INSERT INTO settings (key, value, updated_at_ms) VALUES ('chat.consent', '2', 1)")
      .run();
    db.client
      .prepare(
        "INSERT INTO settings (key, value, updated_at_ms) VALUES ('chat.enabled', 'true', 1)",
      )
      .run();
    keys.setEnabled(true);
    service = makeChatService({
      db,
      keys,
      providers: [fakeProvider()],
      relay: { command: "/A/sondine-mcp", args: [] },
      workDirectory: join(data.dir, "chat"),
      instructions: () => "instructions",
    });
    // Version 2 did not say the names go: the journal waits; « Demander » does not.
    expect((await service.status(undefined)).journalAccepted).toBe(false);
    await service.send({ discussionId: null, text: "Bonjour", choice });
    expect(sessions).toHaveLength(1);
  });

  it("holds updates while an agent answers, not once it has said nothing for ten minutes", async () => {
    let clock = 1_000_000;
    await service.close();
    service = makeChatService({
      db,
      keys,
      providers: [fakeProvider()],
      relay: { command: "/A/sondine-mcp", args: [] },
      workDirectory: join(data.dir, "chat"),
      instructions: () => "instructions",
      now: () => clock,
    });
    await service.setEnabled({ enabled: true });
    expect(service.answering()).toBe(false);
    await service.send({ discussionId: null, text: "Quand rappeler ?", choice });
    const session = sessions.at(-1);
    if (session === undefined) throw new Error("no session");
    clock += IDLE_SESSION_MS - 1;
    expect(service.answering()).toBe(true);
    session.listener({ type: "text", delta: "Demain" });
    clock += IDLE_SESSION_MS - 1;
    expect(service.answering()).toBe(true);
    // A provider that hangs no longer holds them.
    clock += 1;
    expect(service.answering()).toBe(false);
    session.listener({ type: "turn-ended", reason: "complete" });
    expect(service.answering()).toBe(false);
  });

  it("waits at the app's stop for a session its idle end is still closing", async () => {
    await service.close();
    // A CLI slow to exit: its close ends when the test says so.
    let exited = () => undefined as void;
    const slow = fakeProvider();
    service = makeChatService({
      db,
      keys,
      providers: [
        {
          ...slow,
          open: (options, listener) => ({
            ...slow.open(options, listener),
            close: () =>
              new Promise<void>((resolve) => {
                exited = resolve;
              }),
          }),
        },
      ],
      relay: { command: "/A/sondine-mcp", args: [] },
      workDirectory: join(data.dir, "chat"),
      instructions: () => "instructions",
      idleSessionMs: 10,
    });
    await service.setEnabled({ enabled: true });
    await service.send({ discussionId: null, text: "Quand rappeler ?", choice });
    sessions.at(-1)?.listener({ type: "turn-ended", reason: "complete" });
    // The idle end has begun its close, out of the discussions the stop ends.
    await new Promise((resolve) => setTimeout(resolve, 50));
    let stopped = false;
    const stopping = service.close().then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(stopped).toBe(false);
    exited();
    await stopping;
    expect(stopped).toBe(true);
  });

  it("refuses a send that resumes after the app's stop: no key, no session, no discussion", async () => {
    await service.close();
    let created = 0;
    const counted: ChatKeysService = {
      ...keys,
      create: (...args) => {
        created += 1;
        return keys.create(...args);
      },
    };
    service = makeChatService({
      db,
      keys: counted,
      providers: [fakeProvider()],
      relay: { command: "/A/sondine-mcp", args: [] },
      workDirectory: join(data.dir, "chat"),
      instructions: () => "instructions",
    });
    await service.setEnabled({ enabled: true });
    // The send waits on its check of the provider; the stop comes meanwhile.
    const sending = service.send({ discussionId: null, text: "Quand rappeler ?", choice });
    const closing = service.close();
    await expect(sending).rejects.toThrow("Sondine is stopping.");
    await closing;
    expect(created).toBe(0);
    expect(sessions).toHaveLength(0);
    expect(listChatDiscussions(db)).toHaveLength(0);
    // Nothing detects either, once stopped.
    await expect(service.status({ refresh: true })).rejects.toThrow("Sondine is stopping.");
    expect(detections).toBe(1);
  });

  it("streams an answer, with Sondine's tools behind a key of the discussion's own", async () => {
    const status = await service.setEnabled({ enabled: true });
    expect(status.providers?.[0]).toMatchObject({
      id: "claude",
      state: "ready",
      home: "/Users/t/.claude",
    });
    const { discussionId } = await service.send({
      discussionId: null,
      text: "Quand rappeler ?",
      choice,
    });
    const [session] = sessions;
    if (session === undefined) throw new Error("no session");
    expect(session.options).toMatchObject({
      model: "default",
      effort: "low",
      instructions: "instructions",
    });
    expect(session.options.tools?.server).toMatchObject({
      name: "sondine",
      command: "/A/sondine-mcp",
      args: ["--socket", "/tmp/mcp.sock"],
    });
    expect(sessionKey(session.options.tools!.server)).toMatch(/^sdc_/u);
    expect(keys.count()).toBe(1);
    expect(existsSync(session.options.workingDirectory)).toBe(true);
    expect(session.sent).toEqual(["Quand rappeler ?"]);
    // The last choice is kept for next time.
    expect(chatChoice(db)).toEqual(choice);

    session.listener({
      type: "tool-started",
      callId: "t1",
      tool: "search_transcripts",
      input: { text: "rappeler" },
    });
    session.listener({ type: "text", delta: "Jeudi " });
    session.listener({ type: "text", delta: "[10:05](sondine://episode/4?t=1)." });
    session.listener({ type: "tool-ended", callId: "t1", ok: true });
    session.listener({ type: "turn-ended", reason: "complete" });

    const view = await viewOf(discussionId);
    expect(view.discussions).toMatchObject([
      { id: discussionId, title: "Quand rappeler ?", running: false },
    ]);
    expect(view.discussion?.messages.map((m) => [m.role, m.text, m.streaming])).toEqual([
      ["user", "Quand rappeler ?", false],
      ["agent", "Jeudi [10:05](sondine://episode/4?t=1).", false],
    ]);
    expect(view.discussion?.messages[1]?.tools).toEqual([
      {
        id: "t1",
        tool: "search_transcripts",
        state: "done",
        failure: null,
        query: "rappeler",
        episodeId: null,
        fromMs: null,
        personId: null,
        itemId: null,
        day: null,
        results: null,
      },
    ]);
  });

  it("says why each read failed: the edge's reason, the provider's alone, or an answer that ended first", async () => {
    await service.setEnabled({ enabled: true });
    const { discussionId } = await service.send({ discussionId: null, text: "Résume", choice });
    const [session] = sessions;
    if (session === undefined) throw new Error("no session");
    const key = createHash("sha256").update(sessionKey(session.options.tools!.server)).digest();
    const started = (callId: string, input: unknown) =>
      session.listener({ type: "tool-started", callId, tool: "get_episode", input });
    const reported = (outcome: "ok" | "error", failure: "too-long" | null, results: number) =>
      keys.lookup(key)?.onCall({
        tool: "get_episode",
        outcome,
        detail: { episodeId: 4, results },
        reads: { episodes: [4], people: [], items: [] },
        failure,
      });
    // The whole conversation is too long; a window of it is read.
    started("a", { episodeId: 4 });
    reported("error", "too-long", 1_075);
    session.listener({ type: "tool-ended", callId: "a", ok: false });
    started("b", { episodeId: 4, fromMs: 1_800_000_000_000, toMs: 1_800_000_600_000 });
    reported("ok", null, 176);
    session.listener({ type: "tool-ended", callId: "b", ok: true });
    // A failure the edge never saw (the provider refused it itself).
    started("c", { episodeId: 4 });
    session.listener({ type: "tool-ended", callId: "c", ok: false });
    // A read still running when the answer stops.
    started("d", { episodeId: 4 });
    session.listener({ type: "turn-ended", reason: "interrupted" });

    const view = await viewOf(discussionId);
    expect(
      view.discussion?.messages[1]?.tools.map((tool) => [
        tool.id,
        tool.state,
        tool.failure,
        tool.fromMs,
        tool.results,
      ]),
    ).toEqual([
      ["a", "failed", "too-long", null, 1_075],
      ["b", "done", null, 1_800_000_000_000, 176],
      ["c", "failed", "error", null, null],
      ["d", "failed", "unfinished", null, null],
    ]);
  });

  describe("which line a report of the edge is about", () => {
    const setup = async () => {
      await service.setEnabled({ enabled: true });
      const { discussionId } = await service.send({ discussionId: null, text: "Lis", choice });
      const [session] = sessions;
      if (session === undefined) throw new Error("no session");
      const key = createHash("sha256").update(sessionKey(session.options.tools!.server)).digest();
      const window = (n: number) => ({
        episodeId: 4,
        fromMs: 1_800_000_000_000 + n * 600_000,
        toMs: 1_800_000_000_000 + (n + 1) * 600_000,
      });
      const started = (callId: string, n: number) =>
        session.listener({ type: "tool-started", callId, tool: "get_episode", input: window(n) });
      const edge = (
        n: number,
        outcome: "ok" | "error" | "refused",
        failure: "busy" | "too-long" | null,
        results: number | null,
        toolUseId?: string,
      ) =>
        keys.lookup(key)?.onCall({
          tool: "get_episode",
          outcome,
          detail: results === null ? {} : { episodeId: 4, results },
          reads: { episodes: results === null ? [] : [4], people: [], items: [] },
          failure,
          // Keys in another order than the stream's: the same arguments.
          args: { toMs: window(n).toMs, episodeId: 4, fromMs: window(n).fromMs },
          ...(toolUseId === undefined ? {} : { toolUseId }),
        });
      const lines = async () =>
        (await viewOf(discussionId)).discussion?.messages[1]?.tools.map((tool) => [
          tool.id,
          tool.state,
          tool.failure,
          tool.results,
        ]);
      return { session, started, edge, lines };
    };

    for (const named of [true, false]) {
      const how = named ? "by Claude Code's tool use id" : "by the call's arguments";

      it(`finds the call that ended, in any order, ${how}`, async () => {
        const { session, started, edge, lines } = await setup();
        started("A", 0);
        started("B", 1);
        // B ends before A.
        edge(1, "ok", null, 80, named ? "B" : undefined);
        session.listener({ type: "tool-ended", callId: "B", ok: true });
        edge(0, "error", "too-long", 900, named ? "A" : undefined);
        session.listener({ type: "tool-ended", callId: "A", ok: false });
        expect(await lines()).toEqual([
          ["A", "failed", "too-long", 900],
          ["B", "done", null, 80],
        ]);
      });

      it(`gives a refusal for too many reads to the call refused, not to one still running, ${how}`, async () => {
        const { session, started, edge, lines } = await setup();
        started("A", 0);
        started("B", 1);
        started("C", 2);
        // C is refused at once, while A and B run.
        edge(2, "refused", "busy", null, named ? "C" : undefined);
        session.listener({ type: "tool-ended", callId: "C", ok: false });
        expect(await lines()).toEqual([
          ["A", "running", null, null],
          ["B", "running", null, null],
          ["C", "failed", "busy", null],
        ]);
        edge(0, "ok", null, 120, named ? "A" : undefined);
        session.listener({ type: "tool-ended", callId: "A", ok: true });
        edge(1, "ok", null, 90, named ? "B" : undefined);
        session.listener({ type: "tool-ended", callId: "B", ok: true });
        expect(await lines()).toEqual([
          ["A", "done", null, 120],
          ["B", "done", null, 90],
          ["C", "failed", "busy", null],
        ]);
      });
    }

    it("keeps a refusal that comes before the stream names its call, for that call", async () => {
      const { session, started, edge, lines } = await setup();
      started("A", 0);
      // The edge refuses C before the provider's stream says C started.
      edge(2, "refused", "busy", null, "C");
      started("C", 2);
      session.listener({ type: "tool-ended", callId: "C", ok: false });
      expect(await lines()).toEqual([
        ["A", "running", null, null],
        ["C", "failed", "busy", null],
      ]);
    });

    it("without an id, never marks a call failed that is running or will succeed: the refusal waits for the call that fails", async () => {
      const { session, started, edge, lines } = await setup();
      // A and B run with the same arguments; C's refusal comes, without an id,
      // before the stream says C started.
      started("A", 0);
      started("B", 0);
      edge(0, "refused", "busy", null);
      expect(await lines()).toEqual([
        ["A", "running", null, null],
        ["B", "running", null, null],
      ]);
      started("C", 0);
      expect((await lines())?.map(([id, state]) => [id, state])).toEqual([
        ["A", "running"],
        ["B", "running"],
        ["C", "running"],
      ]);
      edge(0, "ok", null, 120);
      session.listener({ type: "tool-ended", callId: "A", ok: true });
      edge(0, "ok", null, 120);
      session.listener({ type: "tool-ended", callId: "B", ok: true });
      session.listener({ type: "tool-ended", callId: "C", ok: false });
      expect(await lines()).toEqual([
        ["A", "done", null, 120],
        ["B", "done", null, 120],
        ["C", "failed", "busy", null],
      ]);
    });

    it("without an id, an answer placed on the wrong identical call does not keep that call's own failure from it", async () => {
      const { session, started, edge, lines } = await setup();
      started("A", 0);
      started("B", 0);
      // B's answer comes first and lands on A, the oldest; A then fails.
      edge(0, "ok", null, 120);
      edge(0, "error", "too-long", 900);
      session.listener({ type: "tool-ended", callId: "A", ok: false });
      session.listener({ type: "tool-ended", callId: "B", ok: true });
      expect(await lines()).toEqual([
        ["A", "failed", "too-long", 900],
        ["B", "done", null, null],
      ]);
    });

    it("without an id, gives a failure to the call the provider says failed, even when another with the same arguments ends first", async () => {
      const { session, started, edge, lines } = await setup();
      started("A", 0);
      started("B", 0);
      // B's failure comes first, then A's answer; nothing is placed on a guess.
      edge(0, "error", "too-long", 900);
      edge(0, "ok", null, 120);
      session.listener({ type: "tool-ended", callId: "A", ok: true });
      session.listener({ type: "tool-ended", callId: "B", ok: false });
      expect(await lines()).toEqual([
        ["A", "done", null, 120],
        ["B", "failed", "too-long", 900],
      ]);
    });
  });

  it("starts a new session with what was said when the model changes", async () => {
    await service.setEnabled({ enabled: true });
    const { discussionId } = await service.send({ discussionId: null, text: "Premier", choice });
    sessions[0]!.listener({ type: "text", delta: "Réponse" });
    sessions[0]!.listener({ type: "turn-ended", reason: "complete" });
    await service.send({
      discussionId,
      text: "Second",
      choice: { ...choice, model: "haiku", effort: "high" },
    });
    expect(sessions[0]!.closed).toBe(true);
    expect(sessions[1]!.options.model).toBe("haiku");
    // Haiku takes no effort: the choice is cleaned.
    expect(sessions[1]!.options.effort).toBeNull();
    expect(sessions[1]!.sent[0]).toContain("User: Premier\nYou: Réponse");
    expect(sessions[1]!.sent[0]?.endsWith("Second")).toBe(true);
    expect(keys.count()).toBe(1);
  });

  it("refuses a second message while the agent answers, and stops on request", async () => {
    await service.setEnabled({ enabled: true });
    const { discussionId } = await service.send({ discussionId: null, text: "Un", choice });
    await expect(service.send({ discussionId, text: "Deux", choice })).rejects.toThrow(
      "still answering",
    );
    await service.stop(discussionId);
    expect(sessions[0]!.interrupted).toBe(true);
    const view = await viewOf(discussionId);
    expect(view.discussion?.messages[1]).toMatchObject({ stopped: true, streaming: false });
  });

  it("erases the discussions that read what is deleted, and only them", async () => {
    await service.setEnabled({ enabled: true });
    const episode = Number(
      db.client
        .prepare(
          `INSERT INTO episodes (state, started_at_ms, grouping_version, classifier_version, created_at_ms, updated_at_ms)
           VALUES ('closed', 1, 'g', 'c', 0, 0)`,
        )
        .run().lastInsertRowid,
    );
    const marie = Number(
      db.client
        .prepare("INSERT INTO people (name, created_at_ms, updated_at_ms) VALUES ('Marie', 0, 0)")
        .run().lastInsertRowid,
    );
    const readEpisode = await service.send({ discussionId: null, text: "Lis", choice });
    const readMarie = await service.send({ discussionId: null, text: "Marie ?", choice });
    const asked = await service.send({ discussionId: null, text: "Juste l'état", choice });
    const keyOf = (n: number) =>
      createHash("sha256").update(sessionKey(sessions[n]!.options.tools!.server)).digest();
    const call = (n: number, tool: string, reads: { episodes?: number[]; people?: number[] }) =>
      keys.lookup(keyOf(n))?.onCall({
        tool,
        outcome: "ok",
        detail: {},
        reads: { episodes: reads.episodes ?? [], people: reads.people ?? [], items: [] },
      });
    call(0, "search_transcripts", { episodes: [episode] });
    call(1, "get_person", { people: [marie] });
    call(2, "get_status", {});
    const episodeKey = keyOf(0);

    // Nothing they read was deleted: all stay.
    service.deleted();
    expect((await viewOf(null)).discussions).toHaveLength(3);

    db.client.prepare("DELETE FROM episodes WHERE id = ?").run(episode);
    service.deleted();
    let view = await viewOf(readEpisode.discussionId);
    expect(view.discussion).toBeNull();
    expect(view.discussions.map((d) => d.id).toSorted()).toEqual(
      [readMarie.discussionId, asked.discussionId].toSorted(),
    );
    expect(view.erased).toBe(1);
    expect(sessions[0]!.closed).toBe(true);
    // Its key is gone with it, and its words are gone from the database.
    expect(keys.lookup(episodeKey)).toBeNull();
    expect(
      db.client.prepare("SELECT count(*) AS n FROM chat_messages WHERE text = 'Lis'").get(),
    ).toEqual({ n: 0 });

    db.client.prepare("DELETE FROM people WHERE id = ?").run(marie);
    service.deleted();
    view = await viewOf(null);
    expect(view.discussions.map((d) => d.id)).toEqual([asked.discussionId]);
    expect(view.erased).toBe(2);
  });

  it("erases the discussions that read a person's episodes when that person goes, and catches up at start", async () => {
    await service.setEnabled({ enabled: true });
    const episode = Number(
      db.client
        .prepare(
          `INSERT INTO episodes (state, started_at_ms, grouping_version, classifier_version, created_at_ms, updated_at_ms)
           VALUES ('closed', 1, 'g', 'c', 0, 0)`,
        )
        .run().lastInsertRowid,
    );
    const journal = await service.send({ discussionId: null, text: "Journal ?", choice });
    const other = await service.send({ discussionId: null, text: "Autre", choice });
    const keyOf = (n: number) =>
      createHash("sha256").update(sessionKey(sessions[n]!.options.tools!.server)).digest();
    // A journal names voices without ids: only its episodes are known.
    keys.lookup(keyOf(0))?.onCall({
      tool: "get_journal",
      outcome: "ok",
      detail: {},
      reads: { episodes: [episode], people: [], items: [] },
    });
    // An answer refused for its size still told times and counts: it counts as read.
    keys.lookup(keyOf(1))?.onCall({
      tool: "get_episode",
      outcome: "error",
      detail: {},
      reads: { episodes: [episode], people: [], items: [] },
    });
    expect(chatReadCount(db, other.discussionId)).toBe(1);

    service.peopleRemoved([episode]);
    expect((await viewOf(null)).discussions).toEqual([]);
    expect(sessions[0]!.closed && sessions[1]!.closed).toBe(true);

    // A deletion core did not see through (it stopped first) is caught up at the next start.
    const kept = await service.send({ discussionId: null, text: "Encore", choice });
    keys.lookup(keyOf(2))?.onCall({
      tool: "search_transcripts",
      outcome: "ok",
      detail: {},
      reads: { episodes: [episode], people: [], items: [] },
    });
    db.client.prepare("DELETE FROM episodes WHERE id = ?").run(episode);
    const relaunched = makeChatService({
      db,
      keys,
      providers: [fakeProvider()],
      relay: null,
      workDirectory: join(data.dir, "chat"),
      instructions: () => "instructions",
    });
    const controller = new AbortController();
    for await (const view of relaunched.watch(kept.discussionId, controller.signal)) {
      expect(view.discussion).toBeNull();
      expect(view.erased).toBe(1);
      controller.abort();
    }
    // Ids of erased discussions are never given again.
    expect(kept.discussionId).toBeGreaterThan(journal.discussionId);
    await relaunched.close();
  });

  it("ends every session when turned off, and keeps the discussions", async () => {
    await service.setEnabled({ enabled: true });
    const { discussionId } = await service.send({ discussionId: null, text: "Un", choice });
    await service.setEnabled({ enabled: false });
    expect(sessions[0]!.closed).toBe(true);
    expect(keys.count()).toBe(0);
    const view = await viewOf(discussionId);
    expect(view.discussions.map((d) => d.id)).toEqual([discussionId]);
    expect(view.discussion?.messages[1]).toMatchObject({ stopped: true, streaming: false });
  });

  it("keeps discussions across launches, and stops an answer a stopped core left streaming", async () => {
    await service.setEnabled({ enabled: true });
    const { discussionId } = await service.send({ discussionId: null, text: "Un", choice });
    sessions[0]!.listener({ type: "text", delta: "Une réponse" });
    sessions[0]!.listener({ type: "turn-ended", reason: "complete" });
    await service.send({ discussionId, text: "Deux", choice });
    sessions[0]!.listener({ type: "text", delta: "Coupé" });
    // Core stops without closing: the second answer is still streaming in the database.
    const relaunched = makeChatService({
      db,
      keys,
      providers: [fakeProvider()],
      relay: null,
      workDirectory: join(data.dir, "chat"),
      instructions: () => "instructions",
    });
    const controller = new AbortController();
    let view: ChatView | undefined;
    for await (const next of relaunched.watch(discussionId, controller.signal)) {
      view = next;
      controller.abort();
    }
    expect(view?.discussion?.messages.map((m) => [m.role, m.text, m.streaming, m.stopped])).toEqual(
      [
        ["user", "Un", false, false],
        ["agent", "Une réponse", false, false],
        ["user", "Deux", false, false],
        // What streamed in memory is lost with the core; the answer reads as stopped.
        ["agent", "", false, true],
      ],
    );
    await relaunched.close();
  });

  it(`keeps at most ${MAX_LIVE_SESSIONS} sessions, ending the oldest idle one`, async () => {
    await service.setEnabled({ enabled: true });
    for (let n = 0; n < MAX_LIVE_SESSIONS; n += 1) {
      await service.send({ discussionId: null, text: `D${n}`, choice });
    }
    // All answering: a fifth is refused before anything changes.
    await expect(service.send({ discussionId: null, text: "D4", choice })).rejects.toThrow(
      "already answering",
    );
    sessions[1]!.listener({ type: "turn-ended", reason: "complete" });
    await service.send({ discussionId: null, text: "D4", choice });
    expect(sessions.map((s) => s.closed)).toEqual([false, true, false, false, false]);
    expect(service.liveSessions()).toBe(MAX_LIVE_SESSIONS);
  });

  it("counts sessions still starting against the cap, so concurrent messages cannot pass it", async () => {
    await service.setEnabled({ enabled: true });
    keys.setListening(false);
    const sends = Array.from({ length: MAX_LIVE_SESSIONS + 1 }, (_, n) =>
      service.send({ discussionId: null, text: `D${n}`, choice }),
    );
    // The fifth is refused at once, while the first four wait for the socket.
    await expect(sends.at(-1)).rejects.toThrow("already answering");
    keys.setListening(true);
    await Promise.all(sends.slice(0, MAX_LIVE_SESSIONS));
    expect(sessions).toHaveLength(MAX_LIVE_SESSIONS);
    expect(keys.count()).toBe(MAX_LIVE_SESSIONS);
  });

  it("cancels a message stopped while its session starts: nothing is sent", async () => {
    await service.setEnabled({ enabled: true });
    keys.setListening(false);
    const pending = service.send({ discussionId: null, text: "Un", choice });
    let summary: ChatView["discussions"][number] | undefined;
    for (let attempt = 0; attempt < 50 && summary === undefined; attempt += 1) {
      [summary] = (await viewOf(null)).discussions;
    }
    await service.stop(summary!.id);
    keys.setListening(true);
    await pending;
    expect(sessions).toEqual([]);
    expect(keys.count()).toBe(0);
    const view = await viewOf(summary!.id);
    expect(view.discussion?.messages[1]).toMatchObject({ stopped: true, streaming: false });
  });

  it("releases the key when the CLI cannot start", async () => {
    await service.setEnabled({ enabled: true });
    openFails = true;
    const { discussionId } = await service.send({ discussionId: null, text: "Un", choice });
    expect(keys.count()).toBe(0);
    const view = await viewOf(discussionId);
    expect(view.discussion?.messages[1]).toMatchObject({
      streaming: false,
      failure: { code: "unavailable" },
    });
  });
});
