import { tmpdir } from "node:os";
import type {
  AssistantModel,
  AssistantProvider,
  AssistantProviderId,
  AssistantStatus,
} from "./contract.ts";
import {
  endProcess,
  startProcess,
  unconfined,
  type Confine,
  type Environment,
} from "./processes.ts";
import { openAntigravitySession, type AntigravityAskOptions } from "./antigravity-ask.ts";

// Antigravity in Sondine (ADR 063): its detection, and « Demander »
// (`antigravity-ask.ts`). `agy --version` says which build; `agy models`, confined behind a gate that lets no generation
// through, says whether the user is signed in (its keychain's sign-in) and
// which models the subscription offers. Nothing of the user's text, no
// model reached.

/** The version Sondine was measured with (agy 1.5.16): an older one is not used. */
export const ANTIGRAVITY_MIN_VERSION = "1.5.16";

/**
 * The journal's model until the user chose one: the one measured end to end
 * on a real request (ADR 063, 2026-12-05), Antigravity's own default on the
 * account it was measured on.
 */
export const ANTIGRAVITY_RECOMMENDED_MODEL = "gemini-4-neon-high";

/** How long detection waits for `agy`. */
const DETECT_TIMEOUT_MS = 30_000;

function versionAtLeast(version: string, minimum: string): boolean {
  const parts = (text: string) => text.split(".").map((part) => Number.parseInt(part, 10));
  const [a, b] = [parts(version), parts(minimum)];
  for (let index = 0; index < 3; index += 1) {
    const x = a[index] ?? 0;
    const y = b[index] ?? 0;
    if (Number.isNaN(x)) return false;
    if (x !== y) return x > y;
  }
  return true;
}

/** Whether Sondine uses this version of `agy`: the one it was measured with, or newer. */
export function antigravitySupported(version: string | null): boolean {
  return version !== null && versionAtLeast(version, ANTIGRAVITY_MIN_VERSION);
}

/** Runs `agy` with `args`, its output and whether it exited well; null past the deadline. */
async function run(
  command: { executable: string; args: readonly string[]; env: Environment; cwd?: string },
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ readonly ok: boolean; readonly out: string; readonly err: string } | null> {
  // Cancelled while it was being prepared (its confinement, the gate): never started.
  if (signal?.aborted === true) return null;
  const child = startProcess(command.executable, command.args, {
    env: command.env,
    ...(command.cwd === undefined ? {} : { cwd: command.cwd }),
  });
  try {
    return await new Promise((resolve) => {
      let out = "";
      let err = "";
      const timer = setTimeout(() => resolve(null), timeoutMs);
      const done = (value: { ok: boolean; out: string; err: string } | null) => {
        clearTimeout(timer);
        resolve(value);
      };
      signal?.addEventListener("abort", () => done(null), { once: true });
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        if (out.length < 64 * 1024) out += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        if (err.length < 16 * 1024) err += chunk;
      });
      child.on("error", () => done(null));
      child.on("close", (code) => done({ ok: code === 0, out, err }));
      child.stdin.end();
    });
  } finally {
    await endProcess(child, 2_000);
  }
}

/** `agy --version` (`1.5.16`): it reads no sign-in and asks nothing. Null when it did not say in time. */
export async function antigravityVersion(
  executable: string,
  env: Environment,
  cwd: string,
  timeoutMs = 10_000,
  signal?: AbortSignal,
): Promise<string | null> {
  const said = await run({ executable, args: ["--version"], env, cwd }, timeoutMs, signal);
  if (said === null || !said.ok) return null;
  return /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/u.exec(said.out)?.[1] ?? null;
}

/** The models `agy models` lists, one `id<TAB>name` a line; each id carries its effort. */
export function antigravityModels(out: string): AssistantModel[] {
  const models: AssistantModel[] = [];
  for (const line of out.split("\n")) {
    const [id, name] = line.split("\t");
    if (id === undefined || name === undefined || !/^[a-z0-9][a-z0-9.-]*$/u.test(id)) continue;
    models.push({
      id,
      name: name.trim(),
      description: null,
      efforts: [],
      defaultEffort: null,
      isDefault: id === ANTIGRAVITY_RECOMMENDED_MODEL,
      recommendation: id === ANTIGRAVITY_RECOMMENDED_MODEL ? "recommended" : null,
    });
  }
  return models;
}

export interface AntigravityProviderOptions {
  /** The `agy` executable and the environment to start it with (ADR 027's locator). */
  readonly locate: () => Promise<{ readonly executable: string | null; readonly env: Environment }>;
  readonly log?: (event: string, fields: Record<string, string | number | boolean | null>) => void;
  /** An empty private folder detection runs in. */
  readonly detectDirectory?: string;
  readonly detectTimeoutMs?: number;
  /** How `agy models` runs: confined behind a gate that lets no generation through (ADR 063). */
  readonly confine?: Confine;
  /** How « Demander »'s sessions run: confined, behind a gate of the session's (ADR 063). */
  readonly ask?: Omit<AntigravityAskOptions, "locate" | "log">;
}

/** Antigravity as a provider of Sondine's: detected, and opened for « Demander ». */
export function createAntigravityProvider(options: AntigravityProviderOptions): AssistantProvider {
  const id: AssistantProviderId = "antigravity";
  const name = "Antigravity";
  const detect = async (signal?: AbortSignal): Promise<AssistantStatus> => {
    const { executable, env } = await options.locate();
    const base = {
      provider: id,
      name,
      executable,
      version: null,
      home: null,
      account: null,
      models: [],
      askProblem: null,
    };
    if (executable === null) return { ...base, state: "missing", problem: null };
    const directory = options.detectDirectory ?? tmpdir();
    const timeoutMs = options.detectTimeoutMs ?? DETECT_TIMEOUT_MS;
    const version = await antigravityVersion(executable, env, directory, timeoutMs, signal);
    if (version === null)
      return { ...base, state: "failed", problem: "Antigravity did not answer." };
    if (!antigravitySupported(version)) {
      return {
        ...base,
        version,
        state: "unsupported",
        problem: `Sondine needs Antigravity ${ANTIGRAVITY_MIN_VERSION} or newer.`,
      };
    }
    const command = await (options.confine ?? unconfined)({
      executable,
      args: ["models"],
      workDirectory: directory,
      env,
    });
    let said: Awaited<ReturnType<typeof run>>;
    try {
      said = await run({ ...command, cwd: command.cwd ?? directory }, timeoutMs, signal);
    } finally {
      command.release?.();
    }
    if (said === null) {
      options.log?.("assistants.antigravity-detect-failed", {});
      return { ...base, version, state: "failed", problem: "Antigravity did not answer." };
    }
    // Its own words, read for one fact: whether it is signed in. Never kept or shown.
    if (/log in|authenticat|not logged/i.test(said.err)) {
      return {
        ...base,
        version,
        state: "signed-out",
        problem: "Nobody is signed in to Antigravity.",
      };
    }
    const models = antigravityModels(said.out);
    if (!said.ok || models.length === 0) {
      options.log?.("assistants.antigravity-detect-failed", { exited: said.ok });
      return { ...base, version, state: "failed", problem: "Antigravity did not answer." };
    }
    return { ...base, version, models, state: "ready", problem: null };
  };
  return {
    id,
    name,
    lab: false,
    detect,
    open: (session, listener) => {
      // Never unconfined: without its confinement, no discussion opens.
      const confine = options.ask?.confine;
      if (confine === undefined) throw new Error("Antigravity's discussions run confined alone.");
      return openAntigravitySession(
        {
          ...options.ask,
          confine,
          locate: options.locate,
          ...(options.log === undefined ? {} : { log: options.log }),
        },
        session,
        listener,
      );
    },
  };
}
