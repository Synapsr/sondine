import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatProvider } from "@sondine/api";
import {
  createJournalEngine,
  JOURNAL_ARTIFACT,
  stopWorkerProcesses,
  type StopWorkersReport,
  type TextEngine,
} from "@sondine/engines";
import {
  codexCheck,
  journalAwaitsYes,
  setCodexCheck,
  setCodexLast,
  journalChoice,
  journalProviderOf,
  journalWriterOf,
  journalSettings,
  carryAiSettings,
} from "@sondine/db";
import { usageError } from "@sondine/protocol";
import { Context, Effect, Layer } from "effect";
import { CoreConfig } from "../config";
import { aiProviders } from "../chat/ai-providers";
import { Database } from "../database";
import { log } from "../log";
import { Models } from "../models/models-layer";
import { prepareWorkDirectory, providerOf } from "../chat/chat-service";
import { ChatKeys, type ChatKeysService } from "../chat/chat-keys";
import { JournalWork } from "./journal-work";
import { TextServerTurns } from "../text-server-turns";
import { VocabularyWork } from "./vocabulary-work";
import { UsageStatistics } from "../usage/usage-layer";

// The daily journal in core (ADR 028): its model, once Models has verified
// it and the build has the server; the user's Claude, through their CLI,
// when they turned on the discussion with it in Agents (ADR 027, amended
// 2026-12-03: then every pass of text goes to it, with the model chosen
// there; run in a private empty folder, never the app's container); and the
// work the analysis scheduler runs.

/**
 * The journal's model until the user chose one in Settings ▸ IA, as IA
 * proposes it (the model the adapter marks `recommended`): Sonnet, measured
 * on Téo's days (ADR 028, ADR 063).
 */

export class JournalEngineProvider extends Context.Service<
  JournalEngineProvider,
  { readonly current: () => TextEngine | null }
>()("sondine/core/JournalEngineProvider") {}

/** One engine per verified file: a model installed while core runs is used at once. */
export const journalEngineLayer = Layer.effect(
  JournalEngineProvider,
  Effect.gen(function* () {
    const config = yield* CoreConfig;
    const models = yield* Models;
    const turns = yield* TextServerTurns;
    const server = config.textServer;
    let engine: { readonly path: string; readonly engine: TextEngine } | null = null;
    // A dictation's cleanup lets this model go when it is idle (ADR 064).
    turns.registerJournal(() => engine?.engine ?? null);
    return JournalEngineProvider.of({
      current: () => {
        if (server === null) return null;
        const installed = models.installed(JOURNAL_ARTIFACT.artifactId);
        if (installed === null) return engine?.engine ?? null;
        if (engine?.path !== installed.path) {
          engine = {
            path: installed.path,
            engine: createJournalEngine({
              server: server.binary,
              socket: server.socket,
              artifact: installed,
              // The dictation's cleanup server goes first: one text server at a time.
              beforeSpawn: () => turns.beforeJournal(),
              onExit: (exit) => {
                if (!exit.expected) {
                  log.warn("journal.server-exited", {
                    code: exit.code,
                    signal: exit.signal,
                    during: exit.during,
                  });
                }
              },
            }),
          };
        }
        return engine.engine;
      },
    });
  }),
);

/**
 * A provider turned off, or another chosen for the journal, takes the
 * journal from the one before at once, whatever else stays on: a request
 * still finding its CLI never starts it (ADR 027, ADR 063). Returns the
 * unsubscription.
 */
export function revokeWithChat(keys: ChatKeysService, work: JournalWork): () => void {
  return keys.onChange(() => work.notice());
}

export interface JournalService {
  readonly work: JournalWork;
  /** The user's Claude CLI as the journal would use it, asked now. */
  claudeStatus(): Promise<ChatProvider>;
  /** Stops every process running the journal's server: at start, only orphans can. */
  stopServers(): Promise<StopWorkersReport>;
}

export class Journal extends Context.Service<Journal, JournalService>()("sondine/core/Journal") {}

export const journalLayer = Layer.effect(
  Journal,
  Effect.gen(function* () {
    const db = yield* Database;
    const engines = yield* JournalEngineProvider;
    const usage = yield* UsageStatistics;
    const config = yield* CoreConfig;
    const keys = yield* ChatKeys;
    // Sondine's checks of Codex's tools, kept by version, model and metadata (ADR 063).
    const providers = aiProviders(config, {
      codexChecks: {
        get: (key) => codexCheck(db, key),
        set: (key, ok) => setCodexCheck(db, key, ok, Date.now()),
        noted: (version, ok) => setCodexLast(db, version, ok, Date.now()),
      },
    });
    // The yes and the journal's model kept before ADR 063, carried once, before any pass reads
    // them; a development build's fake's yes dropped when it is not there.
    carryAiSettings(db, Date.now(), { lab: providers.some((provider) => provider.lab) });
    // One folder per data directory, so a development build never empties the installed app's.
    const tag = createHash("sha256").update(config.dataDir).digest("hex").slice(0, 12);
    const workDirectory = join(tmpdir(), `app.sondine.journal-${tag}`);
    prepareWorkDirectory(workDirectory);
    const known = providers.map((provider) => provider.id);
    // One engine per provider, model and effort chosen for the journal in IA: a new choice takes the next pass.
    let current: { readonly key: string; readonly engine: TextEngine } | null = null;
    const providerEngine = (): TextEngine => {
      const choice = journalChoice(db);
      // The same provider the writer is for: the one chosen, else the first on and agreed to.
      const id = journalProviderOf(db, known) ?? "claude";
      const provider = providers.find((candidate) => candidate.id === id) ?? providers[0]!;
      const model = choice?.provider === provider.id ? choice.model : provider.defaultModel;
      const effort = choice?.provider === provider.id ? choice.effort : null;
      const key = `${provider.id}|${model}|${effort ?? ""}`;
      if (current?.key !== key) {
        current = { key, engine: provider.text({ model, effort, workDirectory }) };
      }
      return current.engine;
    };
    // Claude's state for Settings ▸ IA (the journal's side of ADR 027).
    const claude = providers[0]!;
    let claudeState: ChatProvider["state"] | null = null;
    const detection = claude.chat({
      log: (event, fields) => log.info(event, fields),
      detectDirectory: workDirectory,
    });
    const work = new JournalWork({
      db,
      device: engines.current,
      claude: providerEngine,
      writer: () => journalWriterOf(db, known),
      provider: () => journalProviderOf(db, known) ?? "claude",
      awaitsYes: () => journalAwaitsYes(db, known),
      enabled: () => journalSettings(db).enabled,
      language: () => journalSettings(db).language,
      timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
      onFailed: (code) => usage.error(usageError("journal", code)),
      vocabulary: new VocabularyWork({ db, log }),
      log,
    });
    yield* Effect.acquireRelease(
      Effect.sync(() => revokeWithChat(keys, work)),
      (unsubscribe) => Effect.sync(unsubscribe),
    );
    const server = config.textServer?.binary ?? null;
    return Journal.of({
      work,
      claudeStatus: async () => {
        // A CLI installed or signed in since the last look is found again;
        // a ready one is not looked for again (the login shell takes seconds).
        if (claudeState !== "ready") claude.relocate();
        const status = providerOf(await detection.detect());
        claudeState = status.state;
        return status;
      },
      stopServers: () =>
        server === null
          ? Promise.resolve({ stopped: [], survivors: [] })
          : stopWorkerProcesses(server),
    });
  }),
);
