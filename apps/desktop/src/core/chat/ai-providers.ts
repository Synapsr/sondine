import {
  type Located,
  createClaudeProvider,
  createClaudeTextEngine,
  type AssistantProvider,
  type AssistantProviderId,
  type Confine,
  type TextEngine,
} from "@sondine/engines";
import type { CoreConfigShape } from "../config";
import { claudeLocator, devProviders } from "../flow-lab";
import type { ChatKeysService } from "./chat-keys";
import { chatConfine, claudeConfine, sweepOnce } from "./egress";

// The AI providers core drives (ADR 063), in one list: what « Demander »
// (chat-layer), the journal (journal-layer) and detection start, each
// provider with its own CLI, its confinement and its engines. A provider
// comes into Sondine by its entry here, confined and with the tests that
// prove it; until then Settings ▸ IA shows it « Bientôt » (others.ts).

type Log = (event: string, fields: Record<string, string | number | boolean | null>) => void;

export interface AiProvider {
  readonly id: AssistantProviderId;
  /** As Settings ▸ IA names it; « (labo) » for a development build's fake. */
  readonly name: string;
  /** A development build's fake (`SONDINE_DEV_FAKE_PROVIDERS`), never in a packaged build. */
  readonly lab: boolean;
  /** The journal's model until the user chose one. */
  readonly defaultModel: string;
  /** Runs confined (ADR 063): its sessions then reach Sondine through the MCP endpoint, not the relay. */
  readonly confined: boolean;
  /** Finds its CLI again (one installed or signed in since). */
  readonly relocate: () => void;
  /**
   * « Demander »'s side and its detection. `endpoint`: Sondine's MCP
   * endpoint, whose port a confined session may reach, held until its
   * process exited.
   */
  readonly chat: (options: {
    readonly log: Log;
    readonly detectDirectory: string;
    readonly endpoint?: Pick<ChatKeysService, "endpointPort" | "holdEndpoint">;
  }) => AssistantProvider;
  /** The journal's engine, for a model and an effort. */
  readonly text: (options: {
    readonly model: string;
    readonly effort: string | null;
    readonly workDirectory: string;
  }) => TextEngine;
}

/** For tests: where Claude is, and what its confined starts read outside. */
export interface ClaudeDeps {
  readonly locate?: () => Promise<Located>;
  readonly confine?: Parameters<typeof chatConfine>[2];
}

/** Claude, confined (#86): its CLI found on the login shell, or the flow lab's fake. */
function claude(config: CoreConfigShape, deps: ClaudeDeps = {}): AiProvider {
  const locator = claudeLocator(config);
  const locate = deps.locate ?? locator.locate;
  const journalConfine: Confine | undefined = claudeConfine(config);
  return {
    id: "claude",
    name: "Claude",
    lab: false,
    defaultModel: "sonnet",
    confined: journalConfine !== undefined,
    relocate: locator.refresh,
    chat: ({ log, detectDirectory, endpoint }) => {
      const confine =
        endpoint === undefined
          ? claudeConfine(config, {}, deps.confine)
          : chatConfine(config, endpoint, deps.confine);
      return createClaudeProvider({
        locate,
        log,
        ...(confine === undefined ? {} : { confine }),
        detectDirectory,
      });
    },
    text: ({ model, effort, workDirectory }) =>
      createClaudeTextEngine({
        locate,
        model,
        effort,
        workDirectory,
        ...(journalConfine === undefined ? {} : { confine: journalConfine }),
      }),
  };
}

/**
 * Every provider core drives, in the order Settings ▸ IA lists them: Claude,
 * then a development build's fakes (the engines' fake CLI, unconfined: a
 * script of the repository, no CLI of the user's).
 */
export function aiProviders(
  config: CoreConfigShape,
  options: { readonly sweep?: () => void; readonly claude?: ClaudeDeps } = {},
): readonly AiProvider[] {
  // A crashed core's confined folders go at this one's start, not at its
  // first confined run, which may come hours later.
  (options.sweep ?? sweepOnce)();
  return [
    claude(config, options.claude),
    ...devProviders(config).map((dev): AiProvider => ({
      id: dev.id,
      name: dev.name,
      lab: true,
      defaultModel: "sonnet",
      confined: false,
      relocate: () => undefined,
      chat: ({ log }) =>
        createClaudeProvider({ id: dev.id, name: dev.name, lab: true, locate: dev.locate, log }),
      text: ({ model, effort, workDirectory }) =>
        createClaudeTextEngine({ locate: dev.locate, model, effort, workDirectory }),
    })),
  ];
}
