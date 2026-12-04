import { execFile } from "node:child_process";
import { join } from "node:path";
import { confinedCommand, installOf, newConfinedFolder, removeConfinedFolder } from "./confine.ts";
import type { Environment, Located } from "./processes.ts";

// The other AI CLIs on this Mac (ADR 063), shown in Settings ▸ IA as T3 Code
// shows its providers, while not driven: Antigravity and Cursor come each in
// a change of its own, confined (Téo, 2026-12-03), as Codex came for the
// journal (2026-12-05, its row then its own); Gemini CLI
// shows only when installed. OpenCode is not listed (Téo, 2026-12-04): it
// routes to whatever providers its user configured, under their own terms.
// Only what each says about itself without a session: `--version`, and
// Codex's `login status` (its exit and its first words, never shown, never
// a token). Nothing reaches a model.
//
// Confined like Claude (ADR 063, confine.ts), more tightly still: no
// network, no system service, nothing written but an empty folder (their
// logs and caches go there), nothing read but their install and, for Codex's
// sign-in, its own folder. Measured with codex 0.171.0, agy 1.5.16 and
// opencode 2.3.2 before it left the list.

export type OtherProviderId = "codex" | "gemini" | "cursor" | "antigravity";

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
  /** Its own folder, read for its sign-in: never another CLI's. */
  readonly configuration?: (env: Environment, home: string) => string;
  /** Paths whose metadata alone it needs, measured. */
  readonly metadata?: readonly string[];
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
    configuration: (env, home) => env["CODEX_HOME"] ?? join(home, ".codex"),
    // It looks for a managed configuration under /etc: without seeing the
    // link, it fails to load its own (measured with 0.171.0).
    metadata: ["/etc"],
    status: {
      args: ["login", "status"],
      // Confined, it may first warn that it could not write its PATH aliases.
      read: (out) =>
        /^\s*Logged in/mu.test(out) ? true : /not logged in/iu.test(out) ? false : null,
    },
  },
  { id: "antigravity", name: "agy", always: true },
  { id: "cursor", name: "cursor-agent", always: true },
  { id: "gemini", name: "gemini", always: false },
];

const TIMEOUT_MS = 5_000;

/** The first dotted version a CLI prints (`codex-cli 0.171.0`, `v2.3.2`). */
export function versionOf(output: string): string | null {
  return /\d+\.\d+(?:\.\d+)?/u.exec(output)?.[0] ?? null;
}

function run(
  executable: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  cwd: string | undefined,
): Promise<{ readonly ok: boolean; readonly out: string }> {
  return new Promise((resolve) => {
    execFile(
      executable,
      [...args],
      { env, cwd, timeout: TIMEOUT_MS, maxBuffer: 64 * 1024, windowsHide: true },
      (error, stdout, stderr) => resolve({ ok: error === null, out: `${stdout}\n${stderr}` }),
    );
  });
}

/** Confined in `workDirectory` (ADR 063): its XDG folders and temporary files there too. */
function confined(
  cli: OtherCli,
  executable: string,
  args: readonly string[],
  env: Environment,
  workDirectory: string,
) {
  const install = installOf(executable, env);
  const home = env["HOME"] ?? "";
  const command = confinedCommand(executable, args, {
    workDirectory,
    executables: install.executables,
    readableFiles: install.readableFiles,
    ...(cli.metadata === undefined ? {} : { metadata: cli.metadata }),
    readable: [
      ...install.readable,
      ...(cli.configuration === undefined || home === "" ? [] : [cli.configuration(env, home)]),
    ],
    writable: [],
    services: [],
    ports: [],
  });
  return {
    ...command,
    env: {
      ...env,
      TMPDIR: workDirectory,
      XDG_CACHE_HOME: workDirectory,
      XDG_CONFIG_HOME: workDirectory,
      XDG_DATA_HOME: workDirectory,
      XDG_STATE_HOME: workDirectory,
    },
  };
}

export async function detectOtherProviders(
  locate: (name: string) => Promise<Located>,
  options: {
    /**
     * Each CLI asked confined (macOS), each time in a new folder of its own
     * under `parent` (`CONFINED_PARENT` by default), removed after.
     */
    readonly confined?: {
      readonly parent?: string;
      /** A run's folder could not be removed when it ended: left as it is, for this reason. */
      readonly cleanupRefused?: (reason: "not-a-folder" | "stuck") => void;
    };
  } = {},
): Promise<OtherProviderStatus[]> {
  return await Promise.all(
    OTHER_CLIS.map(async (cli): Promise<OtherProviderStatus> => {
      const { executable, env } = await locate(cli.name);
      const base = { id: cli.id, always: cli.always, executable };
      if (executable === null) return { ...base, version: null, signedIn: null };
      const ask = async (args: readonly string[]) => {
        if (options.confined === undefined) return await run(executable, args, env, undefined);
        const folder = newConfinedFolder(options.confined.parent);
        try {
          const command = confined(cli, executable, args, env, folder);
          return await run(command.executable, command.args, command.env, folder);
        } finally {
          const removed = removeConfinedFolder(folder);
          if (removed === "not-a-folder" || removed === "stuck") {
            options.confined.cleanupRefused?.(removed);
          }
        }
      };
      const [version, status] = await Promise.all([
        ask(["--version"]),
        cli.status === undefined ? null : ask(cli.status.args),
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
