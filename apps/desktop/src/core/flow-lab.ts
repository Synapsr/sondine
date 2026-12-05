import {
  detectOtherProviders,
  makeLocator,
  OTHER_CLIS,
  type Located,
  type OtherProviderStatus,
} from "@sondine/engines";
import { LabCoreSettings } from "../shared/flow-lab";
import type { CoreConfigShape } from "./config";
import { log } from "./log";
import type { CoreLayerOptions } from "./runtime";
import type { UpdateRehearsal } from "./updates/updates-layer";

// Development only: the flow lab (ADR 049, scripts/dev-lab.mjs). When main
// runs as the lab, it hands core `SONDINE_FLOW_LAB`, what the step on screen
// needs: core then reaches nothing but this Mac (the lab's fake Cloud on
// 127.0.0.1), an update comes from the lab, and the agent is the fake
// `claude` of the engines' tests, or none. Production builds leave it out
// (`import.meta.env.DEV`), and a development build reads it only while
// `updates.blocked` is "development", outside a package.

/** The lab's settings for this core; null outside the lab. */
export function labSettings(config: CoreConfigShape): LabCoreSettings | null {
  const given = process.env["SONDINE_FLOW_LAB"];
  if (config.updates.blocked !== "development" || given === undefined) return null;
  const parsed = LabCoreSettings.safeParse(JSON.parse(given));
  if (!parsed.success) {
    log.warn("flow-lab.settings-invalid", {});
    return null;
  }
  return parsed.data;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** A fetch that reaches only this Mac. */
export const loopbackFetch: typeof globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (LOOPBACK.has(url.hostname)) return globalThis.fetch(input, init);
  log.info("flow-lab.network-refused", { host: url.host });
  return Promise.reject(new TypeError(`the flow lab reaches no network (${url.host})`));
};

/** Where the lab's Cloud answers when it is off: a port nothing listens on. */
const OFFLINE_CLOUD = "http://127.0.0.1:9";

export function labCoreOptions(lab: LabCoreSettings, appVersion: string): CoreLayerOptions {
  return {
    compute: {
      beta:
        lab.cloud === null
          ? null
          : {
              endpoint: lab.offline ? OFFLINE_CLOUD : lab.cloud.endpoint,
              serverKey: lab.cloud.key,
            },
      fetch: loopbackFetch,
    },
    models: { fetch: loopbackFetch },
    updates: {
      fetch: loopbackFetch,
      ask: async () => {
        if (lab.offline) return { ok: false, problem: "network" };
        const version = lab.update ? nextPatch(appVersion) : appVersion;
        return {
          ok: true,
          feed: {
            format: "sondine-update",
            formatVersion: 1,
            version,
            minimumMacos: "15.0",
            archive: { sizeBytes: 180 * 1024 ** 2, sha256: "0".repeat(64) },
          },
        };
      },
      // A step that names a version: Settings shows « Mettre à jour et redémarrer »,
      // and its click plays the download and stops where Sondine would restart.
      ...(lab.update ? { rehearsal: labUpdate } : {}),
    },
  };
}

/** The version after `version`: 0.13.0 → 0.13.1. */
export function nextPatch(version: string): string {
  const [major = "0", minor = "0", patch = "0"] = version.split(".");
  return `${major}.${minor}.${Number(patch) + 1}`;
}

const LAB_DOWNLOAD_STEPS = 24;
const LAB_STEP_MS = 250;

/** The lab's update: a download played on a timer, then an install that only says so. */
const labUpdate: UpdateRehearsal = {
  prepare: async (_feed, onProgress, signal) => {
    for (let step = 0; step <= LAB_DOWNLOAD_STEPS; step += 1) {
      if (signal.aborted) throw signal.reason;
      onProgress("downloading", step / LAB_DOWNLOAD_STEPS);
      await new Promise((resolve) => setTimeout(resolve, LAB_STEP_MS));
    }
    onProgress("verifying", null);
    await new Promise((resolve) => setTimeout(resolve, 4 * LAB_STEP_MS));
  },
  install: (feed) => log.info("flow-lab.update-installed", { version: feed.version }),
};

/** A provider besides Claude this build drives, and how to find its CLI. */
export interface DevProvider {
  readonly id: "codex";
  readonly name: string;
  readonly locate: () => Promise<Located>;
}

/**
 * « Codex (labo) » (ADR 063): the engines' fake CLI as a second provider, in
 * a development build whose main was asked for it; none otherwise (the
 * configuration drops it outside development). Claude stays the real one.
 */
export function devProviders(config: CoreConfigShape): readonly DevProvider[] {
  const executable = config.devFakeCodex;
  if (executable === null) return [];
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  return [
    { id: "codex", name: "Codex (labo)", locate: () => Promise.resolve({ executable, env }) },
  ];
}

/**
 * The other AI CLIs Settings ▸ IA lists (ADR 063): found through the login
 * shell outside the lab; in the lab, an invented Mac with Codex signed in
 * and nothing else, so the user's own CLIs are never started.
 */
export function otherProviders(config: CoreConfigShape): () => Promise<OtherProviderStatus[]> {
  const lab = import.meta.env.DEV ? labSettings(config) : null;
  if (lab !== null) {
    return () =>
      Promise.resolve(
        OTHER_CLIS.map((cli) => ({
          id: cli.id,
          always: cli.always,
          executable: cli.id === "codex" ? "/opt/lab/bin/codex" : null,
          version: cli.id === "codex" ? "0.171.0" : null,
          signedIn: cli.id === "codex" ? true : null,
        })),
      );
  }
  const locator = makeLocator({
    names: OTHER_CLIS.map((cli) => cli.name),
    inherited: process.env,
  });
  // Each CLI asked confined (ADR 063), each time in a new folder of its own.
  return () =>
    detectOtherProviders((name) => locator.locate(name), {
      confined: { cleanupRefused: (reason) => log.warn("confine.cleanup-refused", { reason }) },
    });
}

/**
 * The `claude` chat and the journal start: the real one outside the lab; in
 * the lab, its fake (or none), never the user's.
 */
export function claudeLocator(config: CoreConfigShape): {
  readonly locate: () => Promise<Located>;
  readonly refresh: () => void;
} {
  const lab = import.meta.env.DEV ? labSettings(config) : null;
  if (lab !== null) {
    const env: Record<string, string> = { FAKE_CLAUDE_MODE: lab.agent.mode };
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !(key in env)) env[key] = value;
    }
    return {
      locate: () => Promise.resolve({ executable: lab.agent.executable, env }),
      refresh: () => undefined,
    };
  }
  const locator = makeLocator({ names: ["claude"], inherited: process.env });
  return { locate: () => locator.locate("claude"), refresh: () => locator.refresh() };
}

/**
 * The `codex` the journal starts (ADR 063): the real one outside the lab;
 * in the lab, none (the user's CLI is never started there). A development
 * build may name a fake instead (`SONDINE_DEV_CODEX`, the engines'
 * `test/fake-codex.ts` behind a launcher), to see Settings ▸ IA without the
 * user's Codex; a packaged build reads no such variable.
 */
export function codexLocator(config: CoreConfigShape): {
  readonly locate: () => Promise<Located>;
  readonly refresh: () => void;
} {
  const inherited = (): Record<string, string> => {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) env[key] = value;
    }
    return env;
  };
  const fake = import.meta.env.DEV ? process.env["SONDINE_DEV_CODEX"] : undefined;
  if (fake !== undefined && fake !== "") {
    return {
      locate: () => Promise.resolve({ executable: fake, env: inherited() }),
      refresh: () => undefined,
    };
  }
  if (import.meta.env.DEV && labSettings(config) !== null) {
    return {
      locate: () => Promise.resolve({ executable: null, env: {} }),
      refresh: () => undefined,
    };
  }
  const locator = makeLocator({ names: ["codex"], inherited: process.env });
  return { locate: () => locator.locate("codex"), refresh: () => locator.refresh() };
}

/**
 * The `agy` the journal starts (ADR 063): the real one outside the lab; in
 * the lab, none (the user's CLI is never started there).
 */
export function antigravityLocator(config: CoreConfigShape): {
  readonly locate: () => Promise<Located>;
  readonly refresh: () => void;
} {
  if (import.meta.env.DEV && labSettings(config) !== null) {
    return {
      locate: () => Promise.resolve({ executable: null, env: {} }),
      refresh: () => undefined,
    };
  }
  const locator = makeLocator({ names: ["agy"], inherited: process.env });
  return { locate: () => locator.locate("agy"), refresh: () => locator.refresh() };
}
