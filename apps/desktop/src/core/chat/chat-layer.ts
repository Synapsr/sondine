import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClaudeProvider } from "@sondine/engines";
import { claudeLocator, devProviders, otherProviders } from "../flow-lab";
import { chatConfine } from "./egress";
import { Context, Effect, Layer, Stream, SubscriptionRef } from "effect";
import { CoreConfig } from "../config";
import { Database } from "../database";
import { log } from "../log";
import { CoreState } from "../status/core-state";
import { ChatKeys } from "./chat-keys";
import { chatInstructions } from "./chat-instructions";
import { makeChatService, prepareWorkDirectory, type ChatService } from "./chat-service";

// Discussions in core (ADR 027): the providers found through the login
// shell, the relay the agent reads Sondine with, a private working folder
// outside the app group container (a CLI working in it would make macOS ask
// Téo about another app's data), emptied at start and removed at stop, and
// the deletions the discussions follow.

const providerLog = (event: string, fields: Record<string, string | number | boolean | null>) =>
  log.info(event, fields);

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
    const locator = claudeLocator(config);
    // Confined sessions reach Sondine's MCP endpoint, on its port alone,
    // and hold it until their process exited (ADR 063).
    const confine = chatConfine(config, keys);
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const service = makeChatService({
      db,
      keys,
      providers: [
        createClaudeProvider({
          locate: locator.locate,
          log: providerLog,
          // Confined, detection and sessions (ADR 063): the sessions reach
          // Sondine through the local HTTP endpoint, not the stdio relay.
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
      relay:
        config.agentRelay === null
          ? null
          : {
              command: config.agentRelay.path,
              args: config.agentRelay.socketArgument ? ["--socket", config.agentSocket] : [],
            },
      workDirectory,
      instructions: (nowMs) => chatInstructions(timeZone, nowMs),
      relocate: () => locator.refresh(),
      // A confined CLI cannot start the relay: it reaches the endpoint.
      endpoint: confine !== undefined,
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
