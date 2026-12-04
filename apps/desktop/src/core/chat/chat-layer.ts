import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClaudeProvider, type AssistantProvider, type Located } from "@sondine/engines";
import { claudeLocator, devProviders, otherProviders } from "../flow-lab";
import { chatConfine } from "./egress";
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
 * The providers « Demander » drives: Claude, confined outside the flow lab,
 * its detection and sessions reaching Sondine's MCP endpoint on its port
 * alone, holding it until their process exited (ADR 063); then a
 * development build's fakes.
 */
export function chatProviders(
  config: CoreConfigShape,
  keys: Pick<ChatKeysService, "endpointPort" | "holdEndpoint">,
  workDirectory: string,
  /** For tests: where Claude is, and what a confined start reads outside. */
  deps: {
    readonly locate?: () => Promise<Located>;
    readonly confine?: Parameters<typeof chatConfine>[2];
  } = {},
): {
  readonly providers: readonly AssistantProvider[];
  readonly relocate: () => void;
  /** Claude runs confined: its sessions reach the endpoint, not the relay. */
  readonly confined: boolean;
} {
  const locator = claudeLocator(config);
  const confine = chatConfine(config, keys, deps.confine);
  return {
    providers: [
      createClaudeProvider({
        locate: deps.locate ?? locator.locate,
        log: providerLog,
        ...(confine === undefined ? {} : { confine }),
        detectDirectory: workDirectory,
      }),
      // « Codex (labo) », the fake CLI, in a development build that asked for it.
      ...devProviders(config).map((dev) =>
        createClaudeProvider({
          id: dev.id,
          name: dev.name,
          lab: true,
          locate: dev.locate,
          log: providerLog,
        }),
      ),
    ],
    relocate: () => locator.refresh(),
    confined: confine !== undefined,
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
    const chat = chatProviders(config, keys, workDirectory);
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
