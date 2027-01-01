import {
  PARAKEET_ARTIFACTS,
  PARAKEET_ULTRA_ARTIFACT,
  shareReplaceableEngine,
  type AsrEngine,
  type InstalledArtifact,
  type SharedEngine,
} from "@sondine/engines";

// Parakeet's one worker for its three users (near-live text, the dictations'
// final pass, Sondine's own dictation), on the best file installed: Ultra, or
// v3 while Ultra is not there. Once Ultra is verified, the worker changes
// model under the handles, without a restart (the request running ends, v3's
// worker exits, then Ultra loads on the next request), and v3's file is
// erased. A failed or stopped download of Ultra leaves v3 at work.

export interface ParakeetModels {
  installed(artifactId: string): InstalledArtifact | null;
  erase(artifactId: string): Promise<unknown>;
  onInstalled(listener: () => void): void;
}

export interface ParakeetEnginesDeps {
  readonly models: ParakeetModels;
  /** The engine on a verified file (`createParakeetEngine`); null when there is no speech binary. */
  readonly create: ((installed: InstalledArtifact) => AsrEngine) | null;
  readonly log: {
    info(event: string, fields: Record<string, string>): void;
    warn(event: string, fields: Record<string, string>): void;
  };
}

export interface ParakeetEngines {
  readonly live: () => AsrEngine | null;
  readonly dictation: () => AsrEngine | null;
  readonly dictate: () => AsrEngine | null;
  /** Done when the last change of model and its erase are (tests). */
  readonly settled: () => Promise<void>;
}

export function parakeetEngines(deps: ParakeetEnginesDeps): ParakeetEngines {
  const { models, create, log } = deps;
  /** The file to run: the first of `PARAKEET_ARTIFACTS` installed. */
  const best = (): InstalledArtifact | null => {
    for (const artifact of PARAKEET_ARTIFACTS) {
      const installed = models.installed(artifact.artifactId);
      if (installed !== null) return installed;
    }
    return null;
  };
  let shared: { path: string; readonly engine: SharedEngine } | null = null;
  /** The last change of model asked, done once the old worker has exited. */
  let changed: Promise<void> = Promise.resolve();
  let succession: Promise<void> = Promise.resolve();
  /** The shared engine on `installed`; Sondine's dictation goes first, the user waits for it. */
  const runOn = (
    make: (installed: InstalledArtifact) => AsrEngine,
    installed: InstalledArtifact,
  ) => {
    if (shared === null) {
      shared = {
        path: installed.path,
        engine: shareReplaceableEngine(make(installed), 3, { first: [2] }),
      };
    } else if (shared.path !== installed.path) {
      shared.path = installed.path;
      log.info("parakeet.model-changed", { artifact: installed.artifactId });
      changed = shared.engine.replace(make(installed));
    }
    return shared.engine;
  };
  const handle = (index: number): AsrEngine | null => {
    if (create === null) return null;
    const installed = best();
    if (installed === null) return shared?.engine.handles[index] ?? null;
    return runOn(create, installed).handles[index] ?? null;
  };
  /** Once Ultra is verified: the worker moves to it, then the files it replaces go. */
  const succeed = async () => {
    const ultra = models.installed(PARAKEET_ULTRA_ARTIFACT.artifactId);
    if (ultra === null) return;
    if (create !== null && shared !== null) runOn(create, ultra);
    await changed;
    for (const artifact of PARAKEET_ARTIFACTS) {
      if (artifact.replacedBy === undefined || models.installed(artifact.artifactId) === null) {
        continue;
      }
      await models.erase(artifact.artifactId);
      log.info("parakeet.replaced-erased", { artifact: artifact.artifactId });
    }
  };
  models.onInstalled(() => {
    // A failure is kept for the next launch, which tries again; v3 writes meanwhile.
    succession = succession.then(succeed).catch((error: unknown) =>
      log.warn("parakeet.replace-failed", {
        code: error instanceof Error && "code" in error ? String(error.code) : "error",
      }),
    );
  });
  return {
    live: () => handle(0),
    dictation: () => handle(1),
    dictate: () => handle(2),
    settled: () => succession,
  };
}
