import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  AGENT_TOOLS,
  ChatFailure,
  ChatToolUse,
  ServiceFailure,
  type ChatChoice,
  ChatFocus,
  type ChatDiscussion,
  type ChatDiscussionSummary,
  type ChatMessage,
  type ChatProvider,
  ChatProviderId,
  type ChatOthers,
  type ChatStatus,
  type ChatView,
} from "@sondine/api";
import {
  codexLast,
  addChatMessage,
  chatChoice,
  chatDiscussion,
  chatDiscussionsReading,
  chatMessages,
  createChatDiscussion,
  deleteChatDiscussion,
  anyProviderEnabled,
  carryAiSettings,
  journalProviderOf,
  journalWriterOf,
  chatJournalAccepted,
  providerConsent,
  providerEnabled,
  finishChatMessage,
  journalChoice,
  listChatDiscussions,
  recordChatReads,
  setChatChoice,
  setChatDiscussionLimited,
  setChatDiscussionChoice,
  setProviderEnabled,
  setJournalChoice,
  settleInterruptedChatMessages,
  staleChatDiscussions,
  type Database,
  type StoredChatDiscussion,
  type StoredChatMessage,
} from "@sondine/db";
import type {
  AssistantEvent,
  AssistantProvider,
  AssistantSession,
  AssistantStatus,
  OtherProviderStatus,
} from "@sondine/engines";
import * as z from "zod";
import { log } from "../log";
import type { ChatCall, ChatKey, ChatKeysService } from "./chat-keys";
import { replay, withFocus } from "./chat-instructions";

// Discussions with an agent (ADR 027). Off by default; while on, a provider
// process runs only for a discussion Téo writes in, or briefly to say who is
// signed in and which models exist. Discussions are kept in the database
// across launches, with what each agent read (episodes at their input
// generation, people, items of context); a deletion erases exactly the
// discussions that read something since deleted or changed. Core holds in
// memory only the live part: a provider session per discussion Téo writes
// in, with a key of its own that lets the agent read Sondine through the MCP
// edge and nothing else, and the answer streaming. A session idle for ten
// minutes ends; the next message starts another one, told what was said.

/** A provider session idle this long is ended. */
export const IDLE_SESSION_MS = 10 * 60_000;
/** The providers' answer about sign-in and models is reused this long. */
export const PROVIDERS_FRESH_MS = 5 * 60_000;
/** Views sent to a window at most this often while an answer streams. */
const VIEW_INTERVAL_MS = 60;
/** Discussion titles: Téo's first message, cut here. */
const TITLE_CHARS = 80;
/** Provider sessions alive at once; the least recently used idle one ends for a new one. */
export const MAX_LIVE_SESSIONS = 4;
/** How long a new session waits for the MCP socket to listen. */
const LISTEN_TIMEOUT_MS = 5_000;

export interface ChatServiceOptions {
  readonly db: Database;
  readonly keys: ChatKeysService;
  readonly providers: readonly AssistantProvider[];
  /** The relay a provider starts to read Sondine (`sondine-mcp`); null when this build has none. */
  readonly relay: { readonly command: string; readonly args: readonly string[] } | null;
  /**
   * The CLI reaches Sondine through the host's local HTTP endpoint instead
   * of starting the relay (ADR 063): what a confined CLI needs, since the
   * relay's App Sandbox cannot nest in Sondine's.
   */
  readonly endpoint?: boolean;
  /** A private folder outside the app group container: each session's empty working folder. */
  readonly workDirectory: string;
  readonly instructions: (nowMs: number) => string;
  /** The other AI CLIs on this Mac, never driven (ADR 063); none when absent. */
  readonly others?: () => Promise<readonly OtherProviderStatus[]>;
  /**
   * Providers that write the journal and nothing else (Codex, ADR 063):
   * detected while on, never offered for a discussion; turning one on opens
   * no discussion.
   */
  readonly journalOnly?: readonly ChatProviderId[];
  /** Forget where the CLIs are, so a refresh finds one installed meanwhile. */
  readonly relocate?: () => void;
  readonly now?: () => number;
  readonly idleSessionMs?: number;
}

/** The answer streaming into a stored message. */
interface Answer {
  readonly messageId: number;
  text: string;
  tools: ChatToolUse[];
  /** The reads the edge reported for sure (by id, or a failure the provider confirmed). */
  readonly reported: Set<string>;
  /**
   * The reads given an answer by their arguments alone: maybe another
   * identical call's, so a failure the provider confirms still goes to them.
   */
  readonly answered: Set<string>;
  /** Each read's arguments (`argsKey`), to know a call the edge reports without an id. */
  readonly inputs: Map<string, string>;
  /** What the edge reported before the provider's stream named the call (a refusal is instant). */
  pending: ChatCall[];
}

/** Arguments as a key: the same for the same values, whatever the order of their fields. */
export function argsKey(value: unknown): string {
  const sorted = (field: unknown): unknown =>
    Array.isArray(field)
      ? field.map(sorted)
      : typeof field === "object" && field !== null
        ? Object.fromEntries(
            Object.entries(field)
              .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([key, inner]) => [key, sorted(inner)]),
          )
        : field;
  return JSON.stringify(sorted(value ?? {}));
}

/** Whether a report without an id could be about this line: same tool, same arguments. */
const sameCall = (answer: Pick<Answer, "inputs">, call: ChatCall, tool: ChatToolUse): boolean =>
  tool.tool === call.tool &&
  (call.args === undefined || answer.inputs.get(tool.id) === argsKey(call.args));

/**
 * The line a report of the edge is about, or -1 when it cannot be told yet.
 * Reports come when a call ends, in any order, and a refusal (too many at
 * once) comes at once, perhaps before the stream names its call: the order
 * they come in says nothing. Claude Code names its tool use in each request,
 * which is the line's own id. Without it, only an answer is placed now, on
 * the oldest running call with its arguments that has none yet (identical
 * calls get identical answers). A failure waits instead: it is placed when
 * the provider says which call failed (`failedLine`), so a call that is
 * still running, or one that will succeed, is never marked failed.
 */
export function lineOf(
  answer: Pick<Answer, "tools" | "reported" | "answered" | "inputs">,
  call: ChatCall,
): number {
  const unreported = (tool: ChatToolUse) =>
    tool.tool === call.tool && !answer.reported.has(tool.id);
  if (call.toolUseId != null) {
    return answer.tools.findIndex((tool) => tool.id === call.toolUseId && unreported(tool));
  }
  if (call.outcome !== "ok") return -1;
  return answer.tools.findIndex(
    (tool) =>
      unreported(tool) &&
      !answer.answered.has(tool.id) &&
      tool.state === "running" &&
      sameCall(answer, call, tool),
  );
}

/**
 * The failure the edge reported without an id for a call the provider says
 * failed: the oldest one waiting with its tool and arguments.
 */
export function failedReport(
  answer: Pick<Answer, "inputs" | "pending">,
  tool: ChatToolUse,
): ChatCall | undefined {
  return answer.pending.find(
    (call) => call.toolUseId == null && call.outcome !== "ok" && sameCall(answer, call, tool),
  );
}

/** The live part of a discussion Téo writes in; the rest is in the database. */
interface Live {
  readonly id: number;
  /** The live provider session, its choice and its key. */
  session: { handle: AssistantSession; choice: ChatChoice; key: ChatKey | null } | null;
  answer: Answer | null;
  idle: NodeJS.Timeout | null;
  /** A session is starting (waiting for the socket); Stop meanwhile cancels the message. */
  starting: { stopped: boolean; readonly provider: string } | null;
  /** When the session was last used, for the cap. */
  usedAtMs: number;
  /** When the provider last said anything of the answer. */
  heardAtMs: number;
}

/** A provider as the window shows it. */
export const providerOf = (status: AssistantStatus): ChatProvider => ({
  id: status.provider,
  name: status.name,
  state: status.state,
  executable: status.executable,
  version: status.version,
  home: status.home,
  account: status.account,
  models: status.models.map((model) => ({ ...model, efforts: [...model.efforts] })),
  problem: status.problem,
  refused: false,
});

const titleOf = (text: string) => {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length <= TITLE_CHARS ? flat : `${flat.slice(0, TITLE_CHARS - 1)}…`;
};

const sameChoice = (a: ChatChoice, b: ChatChoice) =>
  a.provider === b.provider && a.model === b.model && a.effort === b.effort;

const StoredTools = z.array(ChatToolUse).catch([]);

/** A stored message as the window gets it; what does not parse is dropped, not trusted. */
function messageOf(stored: StoredChatMessage): ChatMessage {
  const failure = ChatFailure.safeParse(stored.failure);
  return {
    id: stored.id,
    role: stored.role,
    text: stored.text,
    atMs: stored.atMs,
    tools: StoredTools.parse(stored.tools),
    streaming: stored.streaming,
    stopped: stored.stopped,
    failure: stored.failure === null ? null : failure.success ? failure.data : null,
  };
}

/** The fields of a tool's arguments a discussion shows (`query`, ids, a day). */
function toolUseOf(callId: string, tool: string, input: unknown): ChatToolUse {
  const args = (typeof input === "object" && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  const id = (key: string) =>
    typeof args[key] === "number" && Number.isInteger(args[key]) && (args[key] as number) > 0
      ? (args[key] as number)
      : null;
  return {
    id: callId,
    tool,
    state: "running",
    failure: null,
    query: tool === "search_transcripts" && typeof args["text"] === "string" ? args["text"] : null,
    episodeId: id("episodeId"),
    fromMs: tool === "get_episode" ? id("fromMs") : null,
    personId: id("personId"),
    itemId: id("itemId"),
    day: typeof args["day"] === "string" ? args["day"] : null,
    results: null,
  };
}

export function makeChatService(options: ChatServiceOptions) {
  const { db, keys } = options;
  const now = options.now ?? Date.now;
  const idleMs = options.idleSessionMs ?? IDLE_SESSION_MS;
  const byId = new Map(options.providers.map((provider) => [provider.id, provider]));
  const live = new Map<number, Live>();
  let revision = 0;
  let erased = 0;
  let detected: { atMs: number; providers: ChatProvider[] } | null = null;
  /** The detection under way, and the set of providers it was asked for. */
  let detecting: { readonly generation: number; readonly promise: Promise<ChatProvider[]> } | null =
    null;
  /** Every detection still running, stale ones too: the app's stop cancels and waits for them. */
  const detections = new Map<Promise<unknown>, AbortController>();
  /** The app's stop began: nothing new starts, no detection, no session, no key. */
  let closed = false;
  const stopping = () => new ServiceFailure("invalid-input", "Sondine is stopping.");
  /** Bumped when a provider is turned on or off: a detection begun before is stale. */
  let generation = 0;
  /** Sessions starting: they count against the cap before they exist. */
  let opening = 0;
  const listeners = new Set<() => void>();

  // The yes and the journal's model kept before ADR 063, carried once; a
  // development build's fake's yes dropped when it is not there.
  carryAiSettings(db, now(), { lab: options.providers.some((provider) => provider.lab) });

  // Answers a stopped core left streaming end as stopped.
  const interrupted = settleInterruptedChatMessages(db);
  if (interrupted > 0) log.info("chat.interrupted-answers", { messages: interrupted });

  const changed = () => {
    revision += 1;
    for (const listener of listeners) listener();
  };

  /** A stored choice whose provider this build still offers. */
  const known = (choice: ReturnType<typeof chatChoice>): ChatChoice | null =>
    choice !== null && byId.has(choice.provider as ChatProviderId)
      ? { ...choice, provider: choice.provider as ChatProviderId }
      : null;

  const journalOnly = new Set<string>(options.journalOnly ?? []);
  /** A provider is on: detection runs, the journal may go to it. */
  const anyOn = () => anyProviderEnabled(db);
  /** A provider that discusses is on: discussions, and their keys, exist. */
  const discussing = () =>
    options.providers.some(
      (provider) => !journalOnly.has(provider.id) && providerEnabled(db, provider.id),
    );
  keys.setEnabled(discussing());
  const assertDiscusses = (provider: string) => {
    if (journalOnly.has(provider)) {
      throw new ServiceFailure("invalid-input", "This provider writes the journal only.");
    }
  };

  const status = (providers: ChatProvider[] | null): ChatStatus => ({
    enabled: keys.enabled(),
    available: options.providers.map((provider) => ({
      id: provider.id,
      name: provider.name,
      enabled: providerEnabled(db, provider.id),
      lab: provider.lab,
      journalOnly: journalOnly.has(provider.id),
      journalAccepted: chatJournalAccepted(db, provider.id),
    })),
    // What Sondine's check found at the journal's last pass, for the version detected (ADR 063).
    providers:
      providers?.map((provider) => ({
        ...provider,
        refused:
          provider.id === "codex" &&
          byId.get(provider.id)?.lab !== true &&
          provider.version !== null &&
          codexLast(db)?.version === provider.version &&
          codexLast(db)?.ok === false,
      })) ?? null,
    choice: known(chatChoice(db)),
    canRead: options.endpoint === true || options.relay !== null,
    journalAccepted: chatJournalAccepted(db, journalProviderOf(db, [...byId.keys()]) ?? "claude"),
    journalProvider: ChatProviderId.safeParse(journalProviderOf(db, [...byId.keys()])).data ?? null,
    journalByProvider: journalWriterOf(db, [...byId.keys()]) === "claude",
    journalChoice: known(journalChoice(db)),
  });

  /**
   * Nothing leaves while the switch is off or without the user's yes in
   * `ai.consent` (ADR 063): checked before and after every wait that comes
   * before a message leaves, relay or not.
   */
  const mayLeave = (provider: string) =>
    keys.enabled() && providerEnabled(db, provider) && providerConsent(db, provider) > 0;
  const assertMayLeave = (provider: string) => {
    assertDiscusses(provider);
    if (!keys.enabled() || !providerEnabled(db, provider)) {
      throw new ServiceFailure("invalid-input", "Discussions are off.");
    }
    if (providerConsent(db, provider) === 0) {
      throw new ServiceFailure("invalid-input", "Say yes to what leaves in Settings › AI first.");
    }
  };

  /** A choice the signed-in CLI offers, its effort one the model takes (else the model's default). */
  const offered = async (choice: ChatChoice): Promise<ChatChoice> => {
    const provider = (await providers(false)).find((candidate) => candidate.id === choice.provider);
    if (provider === undefined || provider.state !== "ready") {
      throw new ServiceFailure("invalid-input", provider?.problem ?? "This provider is not ready.");
    }
    const model = provider.models.find((candidate) => candidate.id === choice.model);
    if (model === undefined) {
      throw new ServiceFailure("invalid-input", "This model is not offered any more.");
    }
    const effort =
      choice.effort !== null && model.efforts.includes(choice.effort)
        ? choice.effort
        : model.defaultEffort;
    return { ...choice, effort };
  };

  const detect = (): Promise<ChatProvider[]> => {
    if (closed) return Promise.reject(stopping());
    if (detecting !== null && detecting.generation === generation) return detecting.promise;
    const asked = generation;
    const controller = new AbortController();
    // Only the providers turned on are asked: a CLI never runs for one that is off.
    const asking = Promise.all(
      options.providers
        .filter((provider) => providerEnabled(db, provider.id))
        .map((provider) => provider.detect(controller.signal)),
    );
    detections.set(asking, controller);
    void asking.then(
      () => detections.delete(asking),
      () => detections.delete(asking),
    );
    const promise: Promise<ChatProvider[]> = asking
      .then((statuses) => {
        if (closed) throw stopping();
        // A switch moved meanwhile: this answer is for another set, never kept.
        if (asked !== generation) return detect();
        const providers = statuses.map(providerOf);
        detected = { atMs: now(), providers };
        log.info("chat.providers", {
          states: providers.map((p) => `${p.id}:${p.state}`).join(","),
        });
        return providers;
      })
      .finally(() => {
        if (detecting?.promise === promise) detecting = null;
      });
    detecting = { generation: asked, promise };
    return promise;
  };

  const providers = async (refresh: boolean): Promise<ChatProvider[]> => {
    if (refresh) {
      options.relocate?.();
      return await detect();
    }
    if (detected !== null && now() - detected.atMs < PROVIDERS_FRESH_MS) return detected.providers;
    return await detect();
  };

  const liveOf = (discussionId: number): Live => {
    let entry = live.get(discussionId);
    if (entry === undefined) {
      entry = {
        id: discussionId,
        session: null,
        answer: null,
        idle: null,
        starting: null,
        usedAtMs: now(),
        heardAtMs: now(),
      };
      live.set(discussionId, entry);
    }
    return entry;
  };

  /** Sessions closing now: the app's stop waits for them too. */
  const closing = new Set<Promise<void>>();
  const closeSession = (session: Live["session"]) => {
    if (session === null) return;
    session.key?.revoke();
    const closed: Promise<void> = session.handle.close().catch(() => {});
    closing.add(closed);
    void closed.finally(() => closing.delete(closed));
  };

  const endSession = (entry: Live) => {
    if (entry.idle !== null) clearTimeout(entry.idle);
    entry.idle = null;
    const session = entry.session;
    entry.session = null;
    closeSession(session);
  };

  /** Ends the answer streaming, stores it as it is, with how it ended. */
  const settle = (
    entry: Live,
    end: { readonly stopped?: boolean; readonly failure?: ChatFailure },
  ) => {
    const answer = entry.answer;
    if (answer === null) return;
    entry.answer = null;
    // A read still running when the answer ended did not finish.
    const tools = answer.tools.map((tool) =>
      tool.state === "running"
        ? { ...tool, state: "failed" as const, failure: "unfinished" as const }
        : tool,
    );
    finishChatMessage(db, answer.messageId, {
      text: answer.text,
      tools,
      stopped: end.stopped === true,
      failure: end.failure ?? null,
    });
  };

  /** Forgets a discussion's live part; with `drop`, its rows too. */
  const forget = (discussionId: number, drop: boolean) => {
    const entry = live.get(discussionId);
    if (entry !== undefined) {
      if (entry.starting !== null) entry.starting.stopped = true;
      endSession(entry);
      if (!drop) settle(entry, { stopped: true });
      live.delete(discussionId);
    }
    if (drop) deleteChatDiscussion(db, discussionId);
  };

  const idleLater = (entry: Live) => {
    if (entry.idle !== null) clearTimeout(entry.idle);
    entry.idle = setTimeout(() => endSession(entry), idleMs);
    entry.idle.unref?.();
  };

  const onEvent = (entry: Live, event: AssistantEvent) => {
    if (live.get(entry.id) !== entry) return;
    entry.heardAtMs = now();
    const answer = entry.answer;
    switch (event.type) {
      case "text":
        if (answer !== null) answer.text += event.delta;
        break;
      case "tool-started":
        if (answer !== null) {
          answer.tools.push(toolUseOf(event.callId, event.tool, event.input));
          answer.inputs.set(event.callId, argsKey(event.input));
          // A report that came first finds its line now.
          const early = answer.pending.find((call) => lineOf(answer, call) !== -1);
          if (early !== undefined) {
            answer.pending = answer.pending.filter((call) => call !== early);
            report(answer, early);
          }
        }
        break;
      case "tool-ended":
        if (answer !== null) {
          const index = answer.tools.findIndex(
            (tool) => tool.id === event.callId && tool.state === "running",
          );
          const tool = answer.tools[index];
          if (tool === undefined) break;
          // A failure the edge reported without an id belongs to this call now.
          const waiting =
            event.ok || answer.reported.has(tool.id) ? undefined : failedReport(answer, tool);
          if (waiting !== undefined) {
            answer.pending = answer.pending.filter((call) => call !== waiting);
            write(answer, index, waiting);
          }
          const now = answer.tools[index] ?? tool;
          answer.tools[index] = event.ok
            ? { ...now, state: now.state === "running" ? "done" : now.state }
            : // The edge said why when it saw the call; the provider alone does not.
              { ...now, state: "failed", failure: now.failure ?? "error" };
        }
        break;
      case "turn-ended":
        settle(entry, { stopped: event.reason === "interrupted" });
        idleLater(entry);
        break;
      case "turn-failed":
        settle(entry, { failure: event.failure });
        idleLater(entry);
        break;
      case "failed":
        log.warn("chat.session-failed", { code: event.failure.code });
        // An answer already settled (an interrupt that ended the process) keeps its state.
        settle(entry, { failure: event.failure });
        endSession(entry);
        break;
    }
    changed();
  };

  /** Writes what the edge said of a call on its line; false when the line is not known yet. */
  const report = (answer: Answer, call: ChatCall): boolean => {
    const index = lineOf(answer, call);
    if (index === -1) return false;
    write(answer, index, call);
    return true;
  };

  /** What the edge said of a call, on the line at `index`. */
  const write = (answer: Answer, index: number, call: ChatCall) => {
    const tool = answer.tools[index];
    if (tool === undefined) return;
    if (call.toolUseId == null && call.outcome === "ok") answer.answered.add(tool.id);
    else answer.reported.add(tool.id);
    const ok = call.outcome === "ok";
    answer.tools[index] = {
      ...tool,
      results: call.detail.results ?? null,
      day: tool.day ?? call.detail.day ?? null,
      episodeId: tool.episodeId ?? call.detail.episodeId ?? null,
      // The edge saw what the agent received: it wins over the provider's word.
      state: ok ? tool.state : "failed",
      failure: ok ? null : (call.failure ?? "error"),
    };
  };

  /** The edge's report of a call: what came back, and what of Sondine it carried. */
  const onCall = (entry: Live, call: ChatCall) => {
    if (live.get(entry.id) !== entry) return;
    // Whatever the agent received counts, an answer refused for its size included
    // (it still gave times and counts); the edge sends no reads for what it withheld.
    if (call.reads.episodes.length + call.reads.people.length + call.reads.items.length > 0) {
      recordChatReads(db, entry.id, call.reads);
    }
    const answer = entry.answer;
    if (answer !== null && !report(answer, call)) answer.pending.push(call);
    changed();
  };

  /** Makes room for one more provider session: the least recently used idle one ends. */
  const makeRoom = () => {
    const alive = [...live.values()].filter((entry) => entry.session !== null);
    if (alive.length + opening < MAX_LIVE_SESSIONS) return;
    const idle = alive
      .filter((entry) => entry.answer === null)
      .toSorted((a, b) => a.usedAtMs - b.usedAtMs)[0];
    if (idle === undefined) {
      throw new ServiceFailure(
        "invalid-input",
        `${MAX_LIVE_SESSIONS} discussions are already answering; wait for one to finish.`,
      );
    }
    endSession(idle);
  };

  /**
   * Starts a provider session for a discussion. Its key and folder are
   * released on any failure, and nothing starts when Stop came meanwhile
   * (the result is then false).
   */
  const openSession = async (entry: Live, choice: ChatChoice): Promise<boolean> => {
    if (closed) return false;
    const provider = byId.get(choice.provider);
    if (provider === undefined) throw new ServiceFailure("invalid-input", "Unknown provider.");
    const starting = { stopped: false, provider: choice.provider };
    entry.starting = starting;
    // Counted from here: no await separates this from `makeRoom`'s check.
    opening += 1;
    let key: ChatKey | null = null;
    let workingDirectory: string | null = null;
    try {
      const endpoint = options.endpoint === true;
      key =
        !endpoint && options.relay === null
          ? null
          : keys.create(
              (call) => onCall(entry, call),
              // Read at every call (ADR 037): « Limiter » applies to the answer under way.
              () => limitOf(entry.id),
            );
      // The CLI reaches Sondine as soon as it starts: the endpoint, or the socket, must listen first.
      const url = key !== null && endpoint ? await keys.whenEndpoint(LISTEN_TIMEOUT_MS) : null;
      if (key !== null && endpoint && url === null) {
        throw new ServiceFailure(
          "invalid-input",
          "Sondine could not open its endpoint for the agent.",
        );
      }
      if (key !== null && !endpoint && !(await keys.whenListening(LISTEN_TIMEOUT_MS))) {
        throw new ServiceFailure(
          "invalid-input",
          "Sondine could not open its socket for the agent.",
        );
      }
      if (
        closed ||
        starting.stopped ||
        live.get(entry.id) !== entry ||
        !mayLeave(choice.provider)
      ) {
        key?.revoke();
        return false;
      }
      const directory = join(options.workDirectory, `d${entry.id}-${now()}`);
      workingDirectory = directory;
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const handle = provider.open(
        {
          model: choice.model,
          effort: choice.effort,
          instructions: options.instructions(now()),
          workingDirectory: directory,
          tools:
            key === null
              ? null
              : url !== null
                ? {
                    // The key in the configuration the CLI reads from a descriptor (ADR 063).
                    server: { kind: "http", name: "sondine", url, key: key.token },
                    names: AGENT_TOOLS,
                  }
                : options.relay === null
                  ? null
                  : {
                      server: {
                        kind: "stdio",
                        name: "sondine",
                        command: options.relay.command,
                        args: options.relay.args,
                        env: { SONDINE_TOKEN: key.token },
                      },
                      names: AGENT_TOOLS,
                    },
        },
        (event) => onEvent(entry, event),
      );
      const close = handle.close;
      entry.session = {
        choice,
        key,
        handle: {
          ...handle,
          close: async () => {
            await close();
            rmSync(directory, { recursive: true, force: true });
          },
        },
      };
      log.info("chat.session-opened", { discussion: entry.id, provider: choice.provider });
      return true;
    } catch (error) {
      key?.revoke();
      if (workingDirectory !== null) rmSync(workingDirectory, { recursive: true, force: true });
      throw error;
    } finally {
      opening -= 1;
      if (entry.starting === starting) entry.starting = null;
    }
  };

  /** Erases discussions (their sessions end, their rows go); says so in the list. */
  const erase = (discussionIds: readonly number[], reason: string) => {
    if (discussionIds.length === 0) return;
    for (const discussionId of discussionIds) forget(discussionId, true);
    erased += discussionIds.length;
    log.info("chat.erased", { discussions: discussionIds.length, reason });
    changed();
  };

  // A deletion core did not see through (it stopped first) is caught up now.
  erase(staleChatDiscussions(db), "start");

  const existing = (discussionId: number): StoredChatDiscussion => {
    const stored = chatDiscussion(db, discussionId);
    if (stored === null) {
      throw new ServiceFailure("not-found", `No discussion ${discussionId}.`);
    }
    return stored;
  };

  /** The focus a discussion started on; null for everything or a shape this core does not know. */
  const focusOf = (stored: StoredChatDiscussion | null): ChatFocus | null => {
    const parsed = ChatFocus.safeParse(stored?.focus);
    return parsed.success ? parsed.data : null;
  };
  /** What a discussion's tools may read now: its focus while « Limiter » is on, else everything. */
  const limitOf = (discussionId: number): ChatFocus | null => {
    const stored = chatDiscussion(db, discussionId);
    return stored?.limited === true ? focusOf(stored) : null;
  };

  const summaryOf = (stored: StoredChatDiscussion): ChatDiscussionSummary => ({
    id: stored.id,
    title: stored.title,
    // The provider it was held with, even one this build no longer drives:
    // the window then starts a new discussion rather than continue it elsewhere.
    provider: ChatProviderId.safeParse(stored.provider).data ?? "claude",
    model: stored.model,
    startedAtMs: stored.startedAtMs,
    updatedAtMs: stored.updatedAtMs,
    running: live.get(stored.id)?.answer != null,
    focus: focusOf(stored),
    limited: stored.limited && focusOf(stored) !== null,
  });

  const view = (discussionId: number | null): ChatView => {
    const list = listChatDiscussions(db).map(summaryOf);
    const stored = discussionId === null ? null : chatDiscussion(db, discussionId);
    let discussion: ChatDiscussion | null = null;
    if (stored !== null) {
      const answer = live.get(stored.id)?.answer ?? null;
      discussion = {
        ...summaryOf(stored),
        effort: stored.effort,
        messages: chatMessages(db, stored.id).map((message) => {
          const shown = messageOf(message);
          // The answer streaming lives in memory until it ends.
          return answer !== null && answer.messageId === message.id
            ? { ...shown, text: answer.text, tools: [...answer.tools], streaming: true }
            : shown;
        }),
      };
    }
    return { revision, discussions: list, discussion, erased };
  };

  return {
    async status(input: { refresh?: boolean | undefined } | undefined): Promise<ChatStatus> {
      if (!anyOn()) return status(null);
      return status(await providers(input?.refresh === true));
    },

    async setEnabled(input: {
      enabled: boolean;
      provider?: ChatProviderId | undefined;
    }): Promise<ChatStatus> {
      const provider = input.provider ?? "claude";
      if (!byId.has(provider)) throw new ServiceFailure("invalid-input", "Unknown provider.");
      setProviderEnabled(db, provider, input.enabled, now(), {
        lab: byId.get(provider)?.lab === true,
      });
      keys.setEnabled(discussing());
      // The journal's provider may be the one just turned off, other ones still on.
      keys.providersChanged();
      generation += 1;
      detected = null;
      if (!input.enabled) {
        // Off ends that provider's sessions at once; the discussions stay on this Mac.
        for (const [discussionId, entry] of live) {
          if (
            entry.session?.choice.provider === provider ||
            entry.starting?.provider === provider
          ) {
            forget(discussionId, false);
          }
        }
      }
      changed();
      return status(anyOn() ? await providers(true) : null);
    },

    /** What each other CLI says of itself: installed, version, signed in; the absent ones that always show. */
    async others(): Promise<ChatOthers> {
      const found = (await options.others?.()) ?? [];
      return {
        providers: found
          .filter((other) => other.always || other.executable !== null)
          .map((other) => ({
            id: other.id,
            installed: other.executable !== null,
            version: other.version,
            signedIn: other.signedIn,
          })),
      };
    },

    async setChoice(input: { choice: ChatChoice }): Promise<ChatStatus> {
      if (!keys.enabled()) throw new ServiceFailure("invalid-input", "Discussions are off.");
      assertDiscusses(input.choice.provider);
      setChatChoice(db, await offered(input.choice), now());
      changed();
      return status(await providers(false));
    },

    async setJournalChoice(input: { choice: ChatChoice }): Promise<ChatStatus> {
      if (!anyOn()) throw new ServiceFailure("invalid-input", "Every provider is off.");
      setJournalChoice(db, await offered(input.choice), now());
      keys.providersChanged();
      changed();
      return status(await providers(false));
    },

    async send(input: {
      discussionId: number | null;
      text: string;
      choice: ChatChoice;
      focus?: ChatFocus | null | undefined;
      limited?: boolean | undefined;
    }): Promise<{ discussionId: number }> {
      if (closed) throw stopping();
      assertMayLeave(input.choice.provider);
      const choice = await offered(input.choice);
      // Asked again after the wait: the app's stop, or the switch turned off, meanwhile stops it here.
      if (closed) throw stopping();
      assertMayLeave(choice.provider);
      // What was said stays with the provider it was said to (ADR 063): never
      // replayed to another, whatever the window sent.
      if (
        input.discussionId !== null &&
        existing(input.discussionId).provider !== choice.provider
      ) {
        throw new ServiceFailure(
          "invalid-input",
          "This discussion is with another provider: start a new one.",
        );
      }
      const current = input.discussionId === null ? undefined : live.get(input.discussionId);
      if (current?.answer != null || current?.starting != null) {
        throw new ServiceFailure("invalid-input", "The agent is still answering.");
      }
      const needsSession =
        current === undefined ||
        current.session === null ||
        !sameChoice(current.session.choice, choice);
      // Refused before anything changes when every session is answering.
      if (needsSession) makeRoom();
      const atMs = now();
      const discussionId =
        input.discussionId ??
        createChatDiscussion(db, {
          title: titleOf(input.text),
          provider: choice.provider,
          model: choice.model,
          effort: choice.effort,
          nowMs: atMs,
          focus: input.focus ?? null,
          limited: input.limited === true && input.focus != null,
        });
      setChatDiscussionChoice(db, discussionId, choice, atMs);
      setChatChoice(db, choice, atMs);
      const earlier = chatMessages(db, discussionId).map(({ role, text }) => ({ role, text }));
      const entry = liveOf(discussionId);
      if (entry.idle !== null) clearTimeout(entry.idle);
      entry.idle = null;
      entry.usedAtMs = atMs;
      entry.heardAtMs = atMs;
      addChatMessage(db, { discussionId, role: "user", text: input.text, atMs, streaming: false });
      const messageId = addChatMessage(db, {
        discussionId,
        role: "agent",
        text: "",
        atMs,
        streaming: true,
      });
      entry.answer = {
        messageId,
        text: "",
        tools: [],
        reported: new Set(),
        answered: new Set(),
        inputs: new Map(),
        pending: [],
      };
      changed();
      if (needsSession) {
        // The previous session (another model) ends once the new one holds
        // its key, so the socket never stops listening in between.
        const previous = entry.session;
        entry.session = null;
        let started: boolean;
        try {
          started = await openSession(entry, choice);
        } catch (error) {
          settle(entry, {
            failure: {
              code: "unavailable",
              message:
                error instanceof ServiceFailure ? error.message : "The agent could not be started.",
            },
          });
          changed();
          return { discussionId };
        } finally {
          closeSession(previous);
        }
        // Stopped, deleted, or discussions turned off, while the socket opened.
        if (!started || live.get(discussionId) !== entry) {
          endSession(entry);
          settle(entry, { stopped: true });
          changed();
          return { discussionId };
        }
      }
      try {
        // The discussion's own focus, stored when it started.
        const text = withFocus(input.text, focusOf(chatDiscussion(db, discussionId)));
        entry.session!.handle.send(needsSession ? replay(earlier, text) : text);
      } catch {
        settle(entry, {
          failure: { code: "crashed", message: "The agent could not take this message." },
        });
        endSession(entry);
        changed();
      }
      return { discussionId };
    },

    async stop(discussionId: number): Promise<Record<string, never>> {
      existing(discussionId);
      const entry = live.get(discussionId);
      if (entry === undefined) return {};
      if (entry.starting !== null) {
        // The message has not left: it never will.
        entry.starting.stopped = true;
        settle(entry, { stopped: true });
        changed();
        return {};
      }
      entry.session?.handle.interrupt();
      return {};
    },

    /** « Limiter » (ADR 037): stored, and read by the discussion's key at its next call. */
    setLimited(discussionId: number, limited: boolean): void {
      existing(discussionId);
      if (limited && focusOf(chatDiscussion(db, discussionId)) === null) {
        throw new ServiceFailure("invalid-input", "This discussion has no focus to limit to.");
      }
      setChatDiscussionLimited(db, discussionId, limited);
      changed();
    },

    async remove(discussionId: number): Promise<Record<string, never>> {
      existing(discussionId);
      forget(discussionId, true);
      changed();
      return {};
    },

    async *watch(discussionId: number | null, signal?: AbortSignal): AsyncGenerator<ChatView> {
      let dirty = true;
      let wake: (() => void) | null = null;
      const listener = () => {
        dirty = true;
        wake?.();
      };
      listeners.add(listener);
      const aborted = () => wake?.();
      signal?.addEventListener("abort", aborted);
      try {
        while (signal?.aborted !== true) {
          if (dirty) {
            dirty = false;
            yield view(discussionId);
            await new Promise((resolve) => setTimeout(resolve, VIEW_INTERVAL_MS));
            continue;
          }
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = null;
        }
      } finally {
        listeners.delete(listener);
        signal?.removeEventListener("abort", aborted);
      }
    },

    /**
     * Something was deleted: the discussions that read something since
     * deleted or changed are erased, their sessions ended. Their words may
     * quote what is gone.
     */
    deleted(): void {
      erase(staleChatDiscussions(db), "deletion");
    },

    /**
     * A person was deleted, or merged into another: discussions that read
     * any of their episodes may hold the name that went (a journal names
     * voices without ids), so they go too.
     */
    peopleRemoved(episodeIds: readonly number[]): void {
      const reading = chatDiscussionsReading(db, episodeIds);
      const stale = staleChatDiscussions(db);
      erase([...new Set([...reading, ...stale])], "person");
    },

    async close(): Promise<void> {
      // Before any wait: a send or a detection resuming from now on is refused.
      closed = true;
      const detecting = [...detections].map(([promise, controller]) => {
        controller.abort();
        return promise.then(
          () => undefined,
          () => undefined,
        );
      });
      const ending = [...live.values()].map(async (entry) => {
        if (entry.starting !== null) entry.starting.stopped = true;
        if (entry.idle !== null) clearTimeout(entry.idle);
        settle(entry, { stopped: true });
        const session = entry.session;
        entry.session = null;
        session?.key?.revoke();
        await session?.handle.close().catch(() => {});
      });
      live.clear();
      // Those it ends now, and those already closing (a discussion ended just before).
      // And the detections, whose confined CLI may hold the endpoint's port too.
      await Promise.all([...ending, ...closing, ...detecting]);
    },

    /**
     * An agent is answering, or a session starts. An answer the provider said
     * nothing of for as long as a session may stay idle is not waited for: an
     * agent that hangs would hold updates for ever (ADR 045).
     */
    answering: () =>
      [...live.values()].some(
        (entry) =>
          entry.starting !== null || (entry.answer !== null && now() - entry.heardAtMs < idleMs),
      ),

    /** For tests and diagnostics: the discussions with a live provider session. */
    liveSessions: () => [...live.values()].filter((entry) => entry.session !== null).length,
  };
}

export type ChatService = ReturnType<typeof makeChatService>;

/** The private working folder of the CLIs: emptied at start (old sessions' files, dead keys). */
export function prepareWorkDirectory(directory: string): void {
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true, mode: 0o700 });
}
