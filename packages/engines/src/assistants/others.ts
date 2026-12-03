import { execFile } from "node:child_process";
import type { Located } from "./processes.ts";

// The other AI CLIs on this Mac (ADR 063), shown in Settings ▸ IA as T3 Code
// shows its providers, but not driven yet: Codex, Antigravity and Cursor
// come each in a change of its own, confined (Téo, 2026-12-03); Gemini CLI
// and OpenCode show only when installed.
// Only what each says about itself without a session: `--version`, and
// Codex's `login status` (its exit and its first words, never shown, never
// a token). Nothing reaches a model.

export type OtherProviderId = "codex" | "gemini" | "cursor" | "antigravity" | "opencode";

export interface OtherProviderStatus {
  readonly id: OtherProviderId;
  /** Shown even when not installed. */
  readonly always: boolean;
  readonly executable: string | null;
  readonly version: string | null;
  /** True or false when the CLI says so without a session; null when it cannot be asked. */
  readonly signedIn: boolean | null;
}

interface OtherCli {
  readonly id: OtherProviderId;
  readonly name: string;
  readonly always: boolean;
  /** A status command that opens no session, and how to read it. */
  readonly status?: {
    readonly args: readonly string[];
    readonly read: (out: string) => boolean | null;
  };
}

export const OTHER_CLIS: readonly OtherCli[] = [
  {
    id: "codex",
    name: "codex",
    always: true,
    status: {
      args: ["login", "status"],
      read: (out) =>
        /^\s*Logged in/u.test(out) ? true : /not logged in/iu.test(out) ? false : null,
    },
  },
  { id: "antigravity", name: "agy", always: true },
  { id: "cursor", name: "cursor-agent", always: true },
  { id: "gemini", name: "gemini", always: false },
  { id: "opencode", name: "opencode", always: false },
];

const TIMEOUT_MS = 5_000;

/** The first dotted version a CLI prints (`codex-cli 0.171.0`, `opencode v2.3.2`). */
export function versionOf(output: string): string | null {
  return /\d+\.\d+(?:\.\d+)?/u.exec(output)?.[0] ?? null;
}

function run(
  executable: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
): Promise<{ readonly ok: boolean; readonly out: string }> {
  return new Promise((resolve) => {
    execFile(
      executable,
      [...args],
      { env, timeout: TIMEOUT_MS, maxBuffer: 64 * 1024, windowsHide: true },
      (error, stdout, stderr) => resolve({ ok: error === null, out: `${stdout}\n${stderr}` }),
    );
  });
}

export async function detectOtherProviders(
  locate: (name: string) => Promise<Located>,
): Promise<OtherProviderStatus[]> {
  return await Promise.all(
    OTHER_CLIS.map(async (cli): Promise<OtherProviderStatus> => {
      const { executable, env } = await locate(cli.name);
      const base = { id: cli.id, always: cli.always, executable };
      if (executable === null) return { ...base, version: null, signedIn: null };
      const [version, status] = await Promise.all([
        run(executable, ["--version"], env),
        cli.status === undefined ? null : run(executable, cli.status.args, env),
      ]);
      // A failed status command says « not logged in » or nothing that can be trusted.
      const said = status === null || cli.status === undefined ? null : cli.status.read(status.out);
      return {
        ...base,
        version: version.ok ? versionOf(version.out) : null,
        signedIn: status?.ok === true ? said : said === false ? false : null,
      };
    }),
  );
}
