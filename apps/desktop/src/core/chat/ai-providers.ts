import {
  type Located,
  ANTIGRAVITY_JOURNAL_TOOLS,
  ANTIGRAVITY_MIN_VERSION,
  ANTIGRAVITY_RECOMMENDED_MODEL,
  antigravitySupported,
  antigravityVersion,
  createAntigravityProvider,
  createAntigravityTextEngine,
  CODEX_MIN_VERSION,
  CODEX_RECOMMENDED_MODEL,
  checkCodexAsk,
  checkCodexTools,
  codexCatalogIn,
  codexCheckKey,
  codexModelFingerprint,
  liveCodexCatalog,
  type CodexCheckResult,
  codexSupported,
  codexVersion,
  createClaudeProvider,
  createClaudeTextEngine,
  createCodexProvider,
  createCodexTextEngine,
  openCodexSession,
  type AssistantProvider,
  type AssistantProviderId,
  type Confine,
  EngineError,
  type TextEngine,
} from "@sondine/engines";
import type { CoreConfigShape } from "../config";
import { antigravityLocator, claudeLocator, codexLocator, devProviders } from "../flow-lab";
import type { ChatKeysService } from "./chat-keys";
import { realpathSync, statSync } from "node:fs";
import { log } from "../log";
import {
  antigravityAskConfine,
  antigravityConfine,
  chatConfine,
  claudeConfine,
  codexAskConfine,
  codexConfine,
  sweepOnce,
} from "./egress";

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

/** The binary actually launched, by its real path, size and time: another build is checked again. */
function binaryOf(executable: string): string {
  try {
    const real = realpathSync(executable);
    const stat = statSync(real);
    return `${real}:${stat.size}:${Math.floor(stat.mtimeMs)}`;
  } catch {
    return executable;
  }
}

/** Where Sondine keeps its checks of Codex's tools: in the database, by version, model and metadata. */
export interface CodexChecks {
  readonly get: (key: string) => "ok" | "refused" | null;
  readonly set: (key: string, ok: boolean) => void;
  /** The last pass's outcome for this version, which Settings ▸ IA says. */
  readonly noted: (version: string, ok: boolean) => void;
}

/** For tests: where Codex is, what its confined starts read outside, the checks kept and the check. */
export interface CodexDeps {
  readonly locate?: () => Promise<Located>;
  readonly confine?: Parameters<typeof codexConfine>[1];
  readonly checks?: CodexChecks;
  readonly check?: typeof checkCodexTools;
  readonly checkAsk?: typeof checkCodexAsk;
}

/**
 * Codex (ADR 063): detected through its own app server, unconfined, never
 * renewing its sign-in; the journal's requests and « Demander »'s sessions
 * confined, with a throwaway sign-in, each behind Sondine's check of the
 * tools the build offers the model.
 */
function codex(config: CoreConfigShape, deps: CodexDeps = {}): AiProvider {
  const locator = codexLocator(config);
  const locate = deps.locate ?? locator.locate;
  const confine = codexConfine(config, deps.confine);
  const kept = new Map<string, "ok" | "refused">();
  const checks: CodexChecks = deps.checks ?? {
    get: (key) => kept.get(key) ?? null,
    set: (key, ok) => kept.set(key, ok ? "ok" : "refused"),
    noted: () => undefined,
  };
  /** A check under way, by its key: the passes that come meanwhile wait for it. */
  const running = new Map<string, Promise<CodexCheckResult>>();
  /** The fingerprint of the model's entry the last pass was checked against. */
  let verified: string | null = null;
  /** The catalog a pass got that was not the one checked: checked before the next. */
  let seen: unknown[] | null = null;
  /** Whether this build's tools, for this model and catalog, are checked and held: run once, kept. */
  const checked = async (
    use: "journal" | "ask",
    build: string,
    model: string,
    models: unknown[],
    check: () => Promise<CodexCheckResult>,
  ): Promise<boolean> => {
    const fingerprint = codexModelFingerprint(models, model);
    if (fingerprint === null) return false;
    // « Demander »'s check is another set of tools: kept apart from the journal's.
    const key = `${use === "ask" ? "ask|" : ""}${codexCheckKey(build, model, fingerprint)}`;
    const found = checks.get(key);
    if (found !== null) return found === "ok";
    const result = running.get(key) ?? check();
    running.set(key, result);
    const outcome = await result.finally(() => running.delete(key));
    log.info("codex.check", {
      use,
      build,
      model,
      ok: outcome.ok,
      ...(outcome.ok ? {} : { reason: outcome.reason, what: outcome.what }),
    });
    // A check that could not run is not kept: the next pass runs it again.
    if (outcome.ok || outcome.reason !== "failed") checks.set(key, outcome.ok);
    return outcome.ok;
  };
  return {
    id: "codex",
    name: "Codex",
    lab: false,
    defaultModel: CODEX_RECOMMENDED_MODEL,
    confined: confine !== undefined,
    relocate: locator.refresh,
    chat: ({ log, detectDirectory, endpoint }) => {
      const ask =
        endpoint === undefined ? undefined : codexAskConfine(config, endpoint, deps.confine);
      return createCodexProvider({
        locate,
        log,
        detectDirectory,
        ...(ask === undefined || confine === undefined
          ? {}
          : {
              confine: ask,
              // Before a session opens: the tools this build offers this model, in the
              // catalog live, checked once on this Mac as « Demander » opens them (ADR 063).
              gate: async (session) => {
                const located = await locate();
                if (located.executable === null) throw new Error("Codex is not installed.");
                const version = await codexVersion(
                  located.executable,
                  located.env,
                  detectDirectory,
                );
                if (version === null || !codexSupported(version)) {
                  throw new Error(`Sondine needs Codex ${CODEX_MIN_VERSION} or newer.`);
                }
                const live = await liveCodexCatalog({
                  executable: located.executable,
                  env: located.env,
                  confine,
                  workDirectory: detectDirectory,
                });
                const refused = new Error(
                  "Codex offers tools Sondine does not know: « Demander » stays closed.",
                );
                if (live === null) throw refused;
                const executable = located.executable;
                const build = `${version}@${binaryOf(executable)}`;
                const run = () =>
                  (deps.checkAsk ?? checkCodexAsk)({
                    executable,
                    env: located.env,
                    model: session.model,
                    models: live,
                    parent: detectDirectory,
                    open: (checkConfine, tools, workingDirectory, listener) =>
                      openCodexSession(
                        {
                          locate: async () => ({ executable, env: located.env }),
                          confine: checkConfine,
                        },
                        {
                          model: session.model,
                          effort: session.effort,
                          instructions: "Check.",
                          tools: {
                            server: {
                              kind: "http",
                              name: "sondine",
                              url: tools.url,
                              key: tools.key,
                            },
                            names: tools.names,
                          },
                          workingDirectory,
                        },
                        listener,
                      ),
                  });
                if (!(await checked("ask", build, session.model, live, run))) throw refused;
              },
            }),
      });
    },
    text: ({ model, effort, workDirectory }) =>
      createCodexTextEngine({
        // Before every pass, its version, as detection checks it: an older Codex writes nothing.
        locate: async () => {
          const located = await locate();
          if (located.executable === null) return located;
          const version = await codexVersion(located.executable, located.env, workDirectory);
          if (version === null || !codexSupported(version)) {
            throw new EngineError(
              "load_failed",
              `Sondine needs Codex ${CODEX_MIN_VERSION} or newer`,
              {
                reason: "unsupported",
              },
            );
          }
          // The flow lab's fake is no CLI of the user's: nothing to check.
          if (confine === undefined) return located;
          // Then the tools this build offers this model, checked once on this Mac (ADR 063),
          // against the catalog live, fetched confined as the pass will fetch it.
          const unchecked = () =>
            new EngineError("load_failed", "codex's tools are not checked", {
              reason: "unchecked",
            });
          const live = await liveCodexCatalog({
            executable: located.executable,
            env: located.env,
            confine,
            workDirectory,
          });
          if (live === null) throw unchecked();
          const executable = located.executable;
          const build = `${version}@${binaryOf(executable)}`;
          // The catalog the last pass got, when it was not the one checked: checked too.
          const catalogs = seen === null ? [live] : [live, seen];
          seen = null;
          let ok = true;
          for (const catalog of catalogs) {
            const run = () =>
              (deps.check ?? checkCodexTools)({
                executable,
                env: located.env,
                model,
                models: catalog,
                parent: workDirectory,
              });
            if (!(await checked("journal", build, model, catalog, run))) ok = false;
          }
          checks.noted(version, ok);
          if (!ok) throw unchecked();
          verified = codexModelFingerprint(live, model);
          return located;
        },
        model,
        effort,
        workDirectory,
        ...(confine === undefined
          ? {}
          : {
              // After the pass, the catalog Codex got for it: another than the one
              // checked is checked before the next pass (ADR 063).
              confine: async (command) => {
                const run = await confine(command);
                return {
                  ...run,
                  release: () => {
                    const home = run.env["CODEX_HOME"];
                    const got = home === undefined ? null : codexCatalogIn(home);
                    if (got !== null && codexModelFingerprint(got, model) !== verified) {
                      log.warn("codex.catalog-changed", { model });
                      seen = got;
                    }
                    run.release?.();
                  },
                };
              },
            }),
      }),
  };
}

/** For tests: where Antigravity is, and how its confined starts' gates are made. */
export interface AntigravityDeps {
  readonly locate?: () => Promise<Located>;
  readonly confine?: Parameters<typeof antigravityConfine>[2];
}

/**
 * Antigravity (ADR 063), for the journal and « Demander »: detected and run
 * confined, each run behind a gate of its own that lets through no request
 * offering the model a tool beyond its list (none for detection, `finish`
 * and `manage_task` for the journal, Antigravity's MCP tools for
 * « Demander », whose gate also reaches Sondine's server), its sign-in read
 * from the user's keychain by `agy` itself.
 */
function antigravity(config: CoreConfigShape, deps: AntigravityDeps = {}): AiProvider {
  const locator = antigravityLocator(config);
  const locate = deps.locate ?? locator.locate;
  const journal = antigravityConfine(config, { tools: ANTIGRAVITY_JOURNAL_TOOLS }, deps.confine);
  const detection = antigravityConfine(
    config,
    { tools: new Set(), generation: false },
    deps.confine,
  );
  return {
    id: "antigravity",
    name: "Antigravity",
    lab: false,
    defaultModel: ANTIGRAVITY_RECOMMENDED_MODEL,
    confined: journal !== undefined,
    relocate: locator.refresh,
    chat: ({ log, detectDirectory, endpoint }) =>
      createAntigravityProvider({
        locate,
        log,
        detectDirectory,
        ...(detection === undefined ? {} : { confine: detection }),
        // « Demander »: each session confined behind a gate of its own, Sondine's server through it.
        ...(endpoint === undefined || detection === undefined
          ? {}
          : {
              ask: {
                confine: (mcp) =>
                  antigravityAskConfine(config, endpoint, mcp, deps.confine) ??
                  (() => {
                    throw new Error("Antigravity runs confined alone.");
                  }),
              },
            }),
      }),
    text: ({ model, workDirectory }) =>
      createAntigravityTextEngine({
        // Before every pass, its version, as detection checks it: an older agy writes nothing.
        locate: async () => {
          const located = await locate();
          if (located.executable === null) return located;
          const version = await antigravityVersion(located.executable, located.env, workDirectory);
          if (!antigravitySupported(version)) {
            throw new EngineError(
              "load_failed",
              `Sondine needs Antigravity ${ANTIGRAVITY_MIN_VERSION} or newer`,
              { reason: "unsupported" },
            );
          }
          return located;
        },
        model,
        workDirectory,
        ...(journal === undefined ? {} : { confine: journal }),
      }),
  };
}

/**
 * Every provider core drives, in the order Settings ▸ IA lists them: Claude,
 * Codex, Antigravity, then a development build's fakes (the engines' fake CLI, unconfined:
 * a script of the repository, no CLI of the user's).
 */
export function aiProviders(
  config: CoreConfigShape,
  options: {
    readonly sweep?: () => void;
    readonly claude?: ClaudeDeps;
    readonly codex?: CodexDeps;
    readonly antigravity?: AntigravityDeps;
    /** Where Sondine keeps its checks of Codex's tools (the journal's database). */
    readonly codexChecks?: CodexChecks;
  } = {},
): readonly AiProvider[] {
  // A crashed core's confined folders go at this one's start, not at its
  // first confined run, which may come hours later.
  (options.sweep ?? sweepOnce)();
  const lab = devProviders(config);
  return [
    claude(config, options.claude),
    // « Codex (labo) » in a development build that asked for it, in Codex's place.
    ...(lab.some((dev) => dev.id === "codex")
      ? []
      : [
          codex(config, {
            ...options.codex,
            ...(options.codexChecks === undefined ? {} : { checks: options.codexChecks }),
          }),
        ]),
    antigravity(config, options.antigravity),
    ...lab.map((dev): AiProvider => ({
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
