import {
  type Located,
  CODEX_MIN_VERSION,
  CODEX_RECOMMENDED_MODEL,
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
  type AssistantProvider,
  type AssistantProviderId,
  type Confine,
  EngineError,
  type TextEngine,
} from "@sondine/engines";
import type { CoreConfigShape } from "../config";
import { claudeLocator, codexLocator, devProviders } from "../flow-lab";
import type { ChatKeysService } from "./chat-keys";
import { realpathSync, statSync } from "node:fs";
import { log } from "../log";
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
    build: string,
    model: string,
    models: unknown[],
    located: { readonly executable: string; readonly env: Located["env"] },
    parent: string,
  ): Promise<boolean> => {
    const fingerprint = codexModelFingerprint(models, model);
    if (fingerprint === null) return false;
    const key = codexCheckKey(build, model, fingerprint);
    const found = checks.get(key);
    if (found !== null) return found === "ok";
    const result =
      running.get(key) ??
      (deps.check ?? checkCodexTools)({
        executable: located.executable,
        env: located.env,
        model,
        models,
        parent,
      });
    running.set(key, result);
    const outcome = await result.finally(() => running.delete(key));
    log.info("codex.check", {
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
          const build = `${version}@${binaryOf(located.executable)}`;
          // The catalog the last pass got, when it was not the one checked: checked too.
          const catalogs = seen === null ? [live] : [live, seen];
          seen = null;
          let ok = true;
          for (const catalog of catalogs) {
            const run = { executable: located.executable, env: located.env };
            if (!(await checked(build, model, catalog, run, workDirectory))) ok = false;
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

/**
 * Every provider core drives, in the order Settings ▸ IA lists them: Claude,
 * Codex, then a development build's fakes (the engines' fake CLI, unconfined:
 * a script of the repository, no CLI of the user's).
 */
export function aiProviders(
  config: CoreConfigShape,
  options: {
    readonly sweep?: () => void;
    readonly claude?: ClaudeDeps;
    readonly codex?: CodexDeps;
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
