import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CODEX_APP_SERVER_ARGUMENTS,
  codexAppServerEnv,
  codexHome,
  codexSignInFresh,
  readCodexSignIn,
} from "./codex.ts";
import type {
  AssistantAccountKind,
  AssistantModel,
  AssistantProvider,
  AssistantProviderId,
  AssistantSessionOptions,
  AssistantStatus,
} from "./contract.ts";
import { openCodexSession } from "./codex-ask.ts";
import { codexCodeModeHost } from "./confine.ts";
import {
  endProcess,
  field,
  readJsonLines,
  startProcess,
  type Confine,
  type Environment,
} from "./processes.ts";

// Codex in Sondine (ADR 063): its detection, and « Demander » (`codex-ask.ts`). Codex
// says who is signed in and which models it offers through its own app
// server, unconfined, with nothing of the user's text: `account/read`,
// never asked to renew the sign-in, and `model/list`. It is asked only
// while the token lasts more than `CODEX_FRESH_MARGIN_MS`: Codex renews a
// token expiring within 5 minutes by itself on any read, and detection
// must never rewrite `~/.codex/auth.json`. Closer to its end, the journal's
// engine renews it on its next pass, so Codex stays signed in: detection
// gives what it last found with that same sign-in, else who the sign-in
// names, read from the file, and the version `codex --version` prints.

/** The version Sondine was measured with (codex-cli 0.171.0): an older one is not used. */
export const CODEX_MIN_VERSION = "0.171.0";

/**
 * The journal's model until the user chose one, as IA proposes it: the one
 * measured end to end on a real request (ADR 063, 2026-12-04), the default
 * of the account it was measured on.
 */
export const CODEX_RECOMMENDED_MODEL = "gpt-6.2-sol";

/** How long detection waits for Codex's app server. */
const DETECT_TIMEOUT_MS = 20_000;

/** Plans Codex names that a company holds: what OpenAI does with the data depends on it. */
const BUSINESS_PLANS = new Set(["team", "business", "enterprise", "edu", "education"]);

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

/** Whether Sondine uses this version of Codex: the one it was measured with, or newer. */
export function codexSupported(version: string | null): boolean {
  return version !== null && versionAtLeast(version, CODEX_MIN_VERSION);
}

/**
 * Codex's version as `codex --version` prints it (`codex-cli 0.171.0`): it
 * reads no sign-in and asks nothing. Null when it did not say in time.
 */
export async function codexVersion(
  executable: string,
  env: Environment,
  cwd: string,
  timeoutMs = 10_000,
  signal?: AbortSignal,
): Promise<string | null> {
  const child = startProcess(executable, ["--version"], { env, cwd });
  try {
    const printed = await new Promise<string | null>((resolve) => {
      let text = "";
      const timer = setTimeout(() => resolve(null), timeoutMs);
      const done = (value: string | null) => {
        clearTimeout(timer);
        resolve(value);
      };
      signal?.addEventListener("abort", () => done(null), { once: true });
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        if (text.length < 4096) text += chunk;
      });
      child.on("error", () => done(null));
      child.on("exit", (code) => done(code === 0 ? text : null));
      child.stdin.on("error", () => done(null));
    });
    // The whole build (`0.172.0-alpha.1`): two builds of one number may offer other tools.
    return printed === null
      ? null
      : (/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/u.exec(printed)?.[1] ?? null);
  } finally {
    await endProcess(child, 2_000);
  }
}

/** The kind of account a plan is. */
export function codexAccountKind(plan: string | null): AssistantAccountKind {
  return plan !== null && BUSINESS_PLANS.has(plan.toLowerCase()) ? "business" : "personal";
}

/** A model as `model/list` gives it, as Sondine shows it; null for a hidden one. */
function modelOf(entry: unknown): AssistantModel | null {
  const id = field.string(entry, "id") ?? field.string(entry, "model");
  if (id === null || field.boolean(entry, "hidden") === true) return null;
  const efforts = field
    .array(entry, "supportedReasoningEfforts")
    .map((option) => field.string(option, "reasoningEffort"))
    .filter((effort): effort is string => effort !== null);
  return {
    id,
    name: field.string(entry, "displayName") ?? id,
    description: field.string(entry, "description"),
    efforts,
    defaultEffort: field.string(entry, "defaultReasoningEffort"),
    isDefault: field.boolean(entry, "isDefault") === true,
    recommendation: id === CODEX_RECOMMENDED_MODEL ? "recommended" : null,
  };
}

/**
 * Who the sign-in's `id_token` names (its email and ChatGPT plan), read from
 * `auth.json` without verifying it, as Codex does; null when it says nothing.
 */
function signedInAccount(home: string | null): AssistantStatus["account"] {
  if (home === null) return null;
  try {
    const auth: unknown = JSON.parse(readFileSync(join(home, "auth.json"), "utf8"));
    const payload = (field.string(field.object(auth, "tokens"), "id_token") ?? "").split(".")[1];
    if (payload === undefined) return null;
    const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const plan = field.string(
      field.object(claims, "https://api.openai.com/auth"),
      "chatgpt_plan_type",
    );
    return { email: field.string(claims, "email"), plan, kind: codexAccountKind(plan) };
  } catch {
    return null;
  }
}

interface AppServerAnswers {
  readonly version: string | null;
  readonly account: unknown;
  readonly models: unknown[];
}

/**
 * `initialize`, then `account/read` (no renewal) and `model/list`, in an
 * empty folder; null when Codex did not answer them all in time.
 */
async function askAppServer(
  executable: string,
  env: Environment,
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<AppServerAnswers | null> {
  // Locked as the renewal's is: no plugin, no analytics, no MCP server (ADR 063).
  const child = startProcess(executable, CODEX_APP_SERVER_ARGUMENTS, {
    env: codexAppServerEnv(env),
    cwd,
  });
  try {
    return await new Promise<AppServerAnswers | null>((resolve) => {
      let version: string | null = null;
      let account: unknown = undefined;
      let models: unknown[] | undefined;
      const timer = setTimeout(() => resolve(null), timeoutMs);
      const done = (value: AppServerAnswers | null) => {
        clearTimeout(timer);
        resolve(value);
      };
      signal?.addEventListener("abort", () => done(null), { once: true });
      const send = (message: Record<string, unknown>) =>
        child.stdin.write(`${JSON.stringify(message)}\n`);
      const settle = () => {
        if (account !== undefined && models !== undefined) done({ version, account, models });
      };
      readJsonLines(
        child.stdout,
        (message) => {
          const id = field.number(message, "id");
          const result = field.object(message, "result");
          if (id === 0) {
            // `codex_cli_rs/0.171.0 (…)`: the version alone.
            version =
              /\/(\d+\.\d+\.\d+)/u.exec(field.string(result, "userAgent") ?? "")?.[1] ?? null;
            send({ method: "initialized" });
            // Never `refreshToken`: detection renews nothing.
            send({ id: 1, method: "account/read", params: {} });
            send({ id: 2, method: "model/list", params: {} });
          } else if (id === 1) {
            account = field.object(result, "account");
            settle();
          } else if (id === 2) {
            models = field.array(result, "data");
            settle();
          }
        },
        () => done(null),
      );
      child.on("error", () => done(null));
      child.on("exit", () => done(null));
      child.stdin.on("error", () => done(null));
      send({
        id: 0,
        method: "initialize",
        params: { clientInfo: { name: "sondine", title: "Sondine", version: "1" } },
      });
    });
  } finally {
    await endProcess(child, 2_000);
  }
}

export interface CodexProviderOptions {
  /** The `codex` executable and the environment to start it with (ADR 027's locator). */
  readonly locate: () => Promise<{ readonly executable: string | null; readonly env: Environment }>;
  readonly log?: (event: string, fields: Record<string, string | number | boolean | null>) => void;
  /** An empty private folder detection runs in. */
  readonly detectDirectory?: string;
  readonly detectTimeoutMs?: number;
  readonly now?: () => number;
  /** How « Demander »'s sessions run confined (ADR 063); unconfined only in tests. */
  readonly confine?: Confine;
  /** What must hold before a session opens: Sondine's check of its tools (ADR 063). */
  readonly gate?: (session: AssistantSessionOptions) => Promise<void>;
}

/** Codex as a provider of Sondine's: detected, and opened for « Demander ». */
export function createCodexProvider(options: CodexProviderOptions): AssistantProvider {
  const id: AssistantProviderId = "codex";
  const name = "Codex";
  const now = options.now ?? Date.now;
  // What detection last found, for the sign-in it found it with (its token's fingerprint).
  let last: { readonly token: string; readonly status: AssistantStatus } | null = null;
  const fingerprint = (token: string) => createHash("sha256").update(token).digest("hex");
  const detect = async (signal?: AbortSignal): Promise<AssistantStatus> => {
    const { executable, env } = await options.locate();
    const base = {
      provider: id,
      name,
      executable,
      version: null,
      home: codexHome(env),
      account: null,
      models: [],
      // « Demander » reaches Sondine's tools through code mode's host, in Codex's own install.
      askProblem:
        executable === null || codexCodeModeHost(executable) !== null
          ? null
          : "Code mode's host is not in Codex's install.",
    };
    if (executable === null) return { ...base, state: "missing", problem: null };
    // A ChatGPT sign-in, read only; an API key is billed by use, not a subscription.
    const signIn = readCodexSignIn(env);
    if (signIn === null) {
      return {
        ...base,
        state: "signed-out",
        problem: "Nobody is signed in to Codex with ChatGPT.",
      };
    }
    // Asked now, Codex would renew it, and rewrite the user's sign-in: the
    // journal's engine renews it on its next pass, and Codex stays signed in.
    if (!codexSignInFresh(signIn, now())) {
      const token = fingerprint(signIn.accessToken);
      options.log?.("assistants.codex-detect-stale", { remembered: last?.token === token });
      if (last?.token === token) return last.status;
      // Another sign-in, or none found yet: its version asked apart, who it names read from the file.
      const version = await codexVersion(
        executable,
        env,
        options.detectDirectory ?? tmpdir(),
        options.detectTimeoutMs ?? DETECT_TIMEOUT_MS,
        signal,
      );
      if (version === null) return { ...base, state: "failed", problem: "Codex did not answer." };
      if (!codexSupported(version)) {
        return {
          ...base,
          version,
          state: "unsupported",
          problem: `Sondine needs Codex ${CODEX_MIN_VERSION} or newer.`,
        };
      }
      return {
        ...base,
        version,
        account: signedInAccount(base.home),
        state: "ready",
        problem: null,
      };
    }
    const answers = await askAppServer(
      executable,
      env,
      options.detectDirectory ?? tmpdir(),
      options.detectTimeoutMs ?? DETECT_TIMEOUT_MS,
      signal,
    );
    if (answers === null) {
      options.log?.("assistants.codex-detect-failed", {});
      return { ...base, state: "failed", problem: "Codex did not answer." };
    }
    if (!codexSupported(answers.version)) {
      return {
        ...base,
        version: answers.version,
        state: "unsupported",
        problem: `Sondine needs Codex ${CODEX_MIN_VERSION} or newer.`,
      };
    }
    if (field.string(answers.account, "type") !== "chatgpt") {
      return {
        ...base,
        version: answers.version,
        state: "signed-out",
        problem: "Nobody is signed in to Codex with ChatGPT.",
      };
    }
    const plan = field.string(answers.account, "planType");
    const ready: AssistantStatus = {
      ...base,
      version: answers.version,
      account: {
        email: field.string(answers.account, "email"),
        plan,
        kind: codexAccountKind(plan),
      },
      models: answers.models.map(modelOf).filter((model) => model !== null),
      state: "ready",
      problem: null,
    };
    last = { token: fingerprint(signIn.accessToken), status: ready };
    return ready;
  };
  return {
    id,
    name,
    lab: false,
    detect,
    open: (session, listener) =>
      openCodexSession(
        {
          locate: options.locate,
          ...(options.confine === undefined ? {} : { confine: options.confine }),
          ...(options.gate === undefined ? {} : { gate: options.gate }),
          ...(options.log === undefined ? {} : { log: options.log }),
        },
        session,
        listener,
      ),
  };
}
