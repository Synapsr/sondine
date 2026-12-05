import {
  type Located,
  CODEX_MIN_VERSION,
  CODEX_RECOMMENDED_MODEL,
  codexSupported,
  codexVersion,
  createClaudeProvider,
  createClaudeTextEngine,
  createCodexProvider,
  createCodexTextEngine,
  type AssistantProvider,
  type AssistantProviderId,
  type Confine,
  EngineError,
  type TextEngine,
} from "@sondine/engines";
import type { CoreConfigShape } from "../config";
import { claudeLocator, codexLocator, devProviders } from "../flow-lab";
import type { ChatKeysService } from "./chat-keys";
import { chatConfine, claudeConfine, codexConfine, sweepOnce } from "./egress";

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
  /**
   * It writes the journal and nothing else: « Demander » never offers it,
   * and turning it on opens no discussion (Codex, until its change, ADR 063).
   */
  readonly journalOnly: boolean;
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
    journalOnly: false,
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

/** For tests: where Codex is, and what its confined starts read outside. */
export interface CodexDeps {
  readonly locate?: () => Promise<Located>;
  readonly confine?: Parameters<typeof codexConfine>[1];
}

/**
 * Codex, for the journal alone (ADR 063): detected through its own app
 * server, unconfined, never renewing its sign-in; the journal's requests
 * confined, with a throwaway sign-in. « Demander » with Codex is a change
 * of its own.
 */
function codex(config: CoreConfigShape, deps: CodexDeps = {}): AiProvider {
  const locator = codexLocator(config);
  const locate = deps.locate ?? locator.locate;
  const confine = codexConfine(config, deps.confine);
  return {
    id: "codex",
    name: "Codex",
    lab: false,
    defaultModel: CODEX_RECOMMENDED_MODEL,
    confined: confine !== undefined,
    journalOnly: true,
    relocate: locator.refresh,
    chat: ({ log, detectDirectory }) => createCodexProvider({ locate, log, detectDirectory }),
    text: ({ model, effort, workDirectory }) =>
      createCodexTextEngine({
        // Before every pass, its version, as detection checks it: an older Codex writes nothing.
        locate: async () => {
          const located = await locate();
          if (located.executable === null) return located;
          const version = await codexVersion(located.executable, located.env, workDirectory);
          if (!codexSupported(version)) {
            throw new EngineError(
              "load_failed",
              `Sondine needs Codex ${CODEX_MIN_VERSION} or newer`,
              {
                reason: "unsupported",
              },
            );
          }
          return located;
        },
        model,
        effort,
        workDirectory,
        ...(confine === undefined ? {} : { confine }),
      }),
  };
}

/**
 * Whether Codex is offered (ADR 063): in a development build alone, until
 * Sondine checks on each user's Mac the tools each version of Codex offers
 * each model (the tools change with the model's metadata as with Codex's
 * version, and a tool that shows no item escapes the tripwire). The one
 * condition to lift then.
 */
export const codexOffered = (packaged: boolean): boolean => !packaged;

/**
 * Every provider core drives, in the order Settings ▸ IA lists them: Claude,
 * Codex in a development build (`codexOffered`), then a development build's
 * fakes (the engines' fake CLI, unconfined: a script of the repository, no
 * CLI of the user's).
 */
export function aiProviders(
  config: CoreConfigShape,
  options: {
    readonly sweep?: () => void;
    readonly claude?: ClaudeDeps;
    readonly codex?: CodexDeps;
    /** For tests: a published build, whatever the test runner's. */
    readonly packaged?: boolean;
  } = {},
): readonly AiProvider[] {
  // A crashed core's confined folders go at this one's start, not at its
  // first confined run, which may come hours later.
  (options.sweep ?? sweepOnce)();
  const lab = devProviders(config);
  return [
    claude(config, options.claude),
    // « Codex (labo) » in a development build that asked for it, in Codex's place.
    ...(lab.some((dev) => dev.id === "codex") ||
    !codexOffered(options.packaged ?? !import.meta.env.DEV)
      ? []
      : [codex(config, options.codex)]),
    ...lab.map((dev): AiProvider => ({
      id: dev.id,
      name: dev.name,
      lab: true,
      defaultModel: "sonnet",
      confined: false,
      journalOnly: false,
      relocate: () => undefined,
      chat: ({ log }) =>
        createClaudeProvider({ id: dev.id, name: dev.name, lab: true, locate: dev.locate, log }),
      text: ({ model, effort, workDirectory }) =>
        createClaudeTextEngine({ locate: dev.locate, model, effort, workDirectory }),
    })),
  ];
}
