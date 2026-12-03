import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatProvider } from "@sondine/api";
import {
  createClaudeProvider,
  createClaudeTextEngine,
  createJournalEngine,
  JOURNAL_ARTIFACT,
  stopWorkerProcesses,
  type StopWorkersReport,
  type TextEngine,
} from "@sondine/engines";
import {
  chatJournalAccepted,
  providerEnabled,
  journalChoice,
  journalSettings,
  carryAiSettings,
  type Database as Db,
  type JournalWriter,
} from "@sondine/db";
import { usageError } from "@sondine/protocol";
import { Context, Effect, Layer } from "effect";
import { CoreConfig } from "../config";
import { claudeLocator, devProviders } from "../flow-lab";
import { Database } from "../database";
import { log } from "../log";
import { Models } from "../models/models-layer";
import { prepareWorkDirectory, providerOf } from "../chat/chat-service";
import { ChatKeys, type ChatKeysService } from "../chat/chat-keys";
import { JournalWork } from "./journal-work";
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
const CLAUDE_DEFAULT_MODEL = "sonnet";

/**
 * The provider chosen for the journal (Settings ▸ IA, ADR 063): Claude until
 * another is; and whether this build drives it (`known`).
 */
function journalProvider(db: Db, known: readonly string[]): string | null {
  const provider = journalChoice(db)?.provider ?? "claude";
  return known.includes(provider) ? provider : null;
}

/**
 * Who writes the journal's text: the user's AI provider when it is on
 * (Settings ▸ IA) and they agreed to what the journal sends, this Mac
 * otherwise. `claude` names any provider, the value the journal kept from
 * when Claude was the only one.
 */
export function journalWriterOf(db: Db, known: readonly string[] = ["claude"]): JournalWriter {
  const provider = journalProvider(db, known);
  return provider !== null && providerEnabled(db, provider) && chatJournalAccepted(db, provider)
    ? "claude"
    : "device";
}

/** The journal's provider is on, but the user has not yet agreed the journal goes with it. */
export function journalAwaitsYes(db: Db, known: readonly string[] = ["claude"]): boolean {
  const provider = journalProvider(db, known);
  return provider !== null && providerEnabled(db, provider) && !chatJournalAccepted(db, provider);
}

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
    const server = config.textServer;
    let engine: { readonly path: string; readonly engine: TextEngine } | null = null;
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
 * The discussion turned off takes Claude back from the journal at once: a
 * request still finding the CLI never starts it (ADR 027). Returns the
 * unsubscription.
 */
export function revokeWithChat(keys: ChatKeysService, work: JournalWork): () => void {
  return keys.onChange(() => {
    if (!keys.enabled()) work.revoke();
  });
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
    // The yes and the journal's model kept before ADR 063, carried once, before any pass reads them.
    carryAiSettings(db, Date.now());
    // One folder per data directory, so a development build never empties the installed app's.
    const tag = createHash("sha256").update(config.dataDir).digest("hex").slice(0, 12);
    const workDirectory = join(tmpdir(), `app.sondine.journal-${tag}`);
    prepareWorkDirectory(workDirectory);
    const locator = claudeLocator(config);
    const locate = locator.locate;
    // « Codex (labo) » in a development build that asked for it (ADR 063).
    const dev = devProviders(config);
    const known = ["claude", ...dev.map((provider) => provider.id)];
    // One engine per provider, model and effort chosen for the journal in IA: a new choice takes the next pass.
    let claude: { readonly key: string; readonly engine: TextEngine } | null = null;
    const claudeEngine = (): TextEngine => {
      const choice = journalChoice(db);
      const provider =
        choice !== null && known.includes(choice.provider) ? choice.provider : "claude";
      const model = choice?.provider === provider ? choice.model : CLAUDE_DEFAULT_MODEL;
      const effort = choice?.provider === provider ? choice.effort : null;
      const key = `${provider}|${model}|${effort ?? ""}`;
      if (claude?.key !== key) {
        const located = dev.find((candidate) => candidate.id === provider)?.locate ?? locate;
        claude = {
          key,
          engine: createClaudeTextEngine({ locate: located, model, effort, workDirectory }),
        };
      }
      return claude.engine;
    };
    let claudeState: ChatProvider["state"] | null = null;
    const provider = createClaudeProvider({
      locate,
      log: (event, fields) => log.info(event, fields),
    });
    const work = new JournalWork({
      db,
      device: engines.current,
      claude: claudeEngine,
      writer: () => journalWriterOf(db, known),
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
        if (claudeState !== "ready") locator.refresh();
        const status = providerOf(await provider.detect());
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
