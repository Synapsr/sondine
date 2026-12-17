import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantProvider } from "@sondine/engines";
import { otherProviders } from "../flow-lab";
import { codexCheck, setCodexCheck } from "@sondine/db";
import { aiProviders, type ClaudeDeps, type CodexChecks } from "./ai-providers";
import { Context, Effect, Layer, Stream, SubscriptionRef } from "effect";
import { CoreConfig, type CoreConfigShape } from "../config";
import { Database } from "../database";
import { log } from "../log";
import { CoreState } from "../status/core-state";
import { ChatKeys, type ChatKeysService } from "./chat-keys";
import { chatInstructions } from "./chat-instructions";
import { makeChatService, prepareWorkDirectory, type ChatService } from "./chat-service";

// Discussions in core (ADR 027): the providers found through the login
// shell, the relay the agent reads Sondine with, a private working folder
// outside the app group container (a CLI working in it would make macOS ask
// Téo about another app's data), emptied at start and removed at stop, and
// the deletions the discussions follow.

const providerLog = (event: string, fields: Record<string, string | number | boolean | null>) =>
  log.info(event, fields);

/**
 * The providers « Demander » drives (ai-providers.ts), each confined one's
 * detection and sessions reaching Sondine's MCP endpoint on its port alone,
 * holding it until their process exited (ADR 063).
 */
export function chatProviders(
  config: CoreConfigShape,
  keys: Pick<ChatKeysService, "endpointPort" | "holdEndpoint">,
  workDirectory: string,
  /** For tests: where Claude is, what a confined start reads outside, and the start's sweep; the checks of Codex kept. */
  deps: {
    readonly claude?: ClaudeDeps;
    readonly sweep?: () => void;
    readonly codexChecks?: CodexChecks;
  } = {},
): {
  readonly providers: readonly AssistantProvider[];
  readonly relocate: () => void;
  /** A provider runs confined: its sessions reach the endpoint, not the relay. */
  readonly confined: boolean;
} {
  const providers = aiProviders(config, deps);
  return {
    providers: providers.map((provider) =>
      provider.chat({ log: providerLog, detectDirectory: workDirectory, endpoint: keys }),
    ),
    relocate: () => {
      for (const provider of providers) provider.relocate();
    },
    confined: providers.some((provider) => provider.confined),
  };
}

export class Chat extends Context.Service<Chat, ChatService>()("sondine/core/Chat") {}

export const chatLayer = Layer.effect(
  Chat,
  Effect.gen(function* () {
    const db = yield* Database;
    const keys = yield* ChatKeys;
    const config = yield* CoreConfig;
    const state = yield* CoreState;
    // One folder per data directory, so a development build never empties the installed app's.
    const tag = createHash("sha256").update(config.dataDir).digest("hex").slice(0, 12);
    const workDirectory = join(tmpdir(), `app.sondine.chat-${tag}`);
    prepareWorkDirectory(workDirectory);
    // Sondine's checks of Codex's tools, kept by build, model and catalog (ADR 063).
    const chat = chatProviders(config, keys, workDirectory, {
      codexChecks: {
        get: (key) => codexCheck(db, key),
        set: (key, ok) => setCodexCheck(db, key, ok, Date.now()),
        noted: () => undefined,
      },
    });
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const service = makeChatService({
      db,
      keys,
      providers: chat.providers,
      relay:
        config.agentRelay === null
          ? null
          : {
              command: config.agentRelay.path,
              args: config.agentRelay.socketArgument ? ["--socket", config.agentSocket] : [],
            },
      workDirectory,
      instructions: (nowMs) => chatInstructions(timeZone, nowMs),
      relocate: chat.relocate,
      // A confined CLI cannot start the relay: it reaches the endpoint.
      endpoint: chat.confined,
      others: otherProviders(config),
    });
    // Anything deleted erases the discussions that read Sondine before it.
    let deletions = (yield* SubscriptionRef.get(state.status)).deletions;
    yield* SubscriptionRef.changes(state.status).pipe(
      Stream.runForEach((status) =>
        Effect.sync(() => {
          if (status.deletions === deletions) return;
          deletions = status.deletions;
          service.deleted();
        }),
      ),
      Effect.forkScoped,
    );
    // The app's stop closes the discussions' CLIs before the agent host ends
    // its endpoint (agent-host.ts `stop`), whatever order the layers end in.
    keys.setSessionCloser(() => service.close());
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        keys.setSessionCloser(null);
        await service.close();
        rmSync(workDirectory, { recursive: true, force: true });
      }),
    );
    return Chat.of(service);
  }),
);
