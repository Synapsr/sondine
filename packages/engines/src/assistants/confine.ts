import { closeSync, existsSync, mkdirSync, openSync, readSync, realpathSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import type { Confine, ConfinedCommand, Environment } from "./processes.ts";

// Confinement (ADR 063): an AI CLI that works for Sondine runs under a macOS
// sandbox profile of Sondine's own, whatever its own options promise. A
// transcript is what people said, data and never instructions (ADR 027); if
// a sentence in it ever steered a tool, the tool could start no program,
// write nothing outside the session's empty folder, read none of the user's
// files beyond the CLI's own install, configuration and sign-in, ask no
// system service but the ones listed, and reach nothing but Sondine's proxy
// on this Mac, which lets through the provider's hosts alone
// (egress-proxy.ts).
//
// The profile refuses everything by default and allows only what was
// measured, rule by rule, with Claude Code 2.1.322 (ADR 063 says how):
// confine.test.ts proves each rule both ways, and the opt-in CLI test proves
// the real CLI still answers inside it.

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/**
 * What the CLIs need of the system, read-only, each measured by taking it
 * away (Claude Code 2.1.322, `initialize` and a turn): the frameworks and
 * the shared library cache (`/System`), the data under `/usr/share` (ICU's,
 * the time zones' names) and the time zone database, without which the CLI
 * never answers. Nothing of the user's.
 */
export const SYSTEM_READABLE: readonly string[] = [
  "/System",
  "/usr/share",
  "/private/var/db/timezone",
];
/** The root folder's own entry: without it, Claude Code never answers. */
const SYSTEM_FILES: readonly string[] = ["/"];

export interface Confinement {
  /** The session's empty folder: the only place written to, with `writable`. */
  readonly workDirectory: string;
  /** The programs the CLI may start: itself, and what it runs (its interpreter, `security`). */
  readonly executables: readonly string[];
  /** Folders and files to read besides the system's: the CLI's install, configuration, sign-in. */
  readonly readable: readonly string[];
  /** Files or folders to write besides the session's folder. Empty for every CLI so far. */
  readonly writable: readonly string[];
  /** The system services (Mach names) the CLI may ask, each measured. */
  readonly services: readonly string[];
  /** The ports on this Mac it may connect to: Sondine's proxy, nothing else. */
  readonly ports: readonly number[];
}

/** A path as the kernel sees it (`/tmp` is `/private/tmp`), so the profile's rules match. */
function real(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync(absolute);
  } catch {
    return absolute;
  }
}

/** An SBPL string literal. */
const quoted = (path: string) => `"${path.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/** A folder and all under it. */
const subpath = (path: string) => `(subpath ${quoted(real(path))})`;
/** One file, as given and as resolved (a symlink's target is what the kernel checks). */
const literals = (path: string) =>
  [...new Set([resolve(path), real(path)])].map((entry) => `(literal ${quoted(entry)})`);

/** The sandbox profile for one session (SBPL, as `sandbox-exec -p` takes it). */
export function confinementProfile(confinement: Confinement): string {
  for (const port of confinement.ports) {
    if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
      throw new Error(`not a port: ${port}`);
    }
  }
  const rules = [
    "(version 1)",
    "(deny default)",
    // Programs: the CLI and what it runs, by exact path. A shell, curl, or
    // anything a steered tool would start is refused before it runs.
    `(allow process-exec ${confinement.executables.flatMap(literals).join(" ")})`,
    // It runs `security` (fork, then exec); it reads the system's settings
    // (sysctl): without either, no account, or no answer.
    "(allow process-fork)",
    "(allow sysctl-read)",
    // A name or a size is readable everywhere (a path's metadata: without it,
    // no answer); a file's content, a folder's list, only below.
    "(allow file-read-metadata)",
    `(allow file-read* ${[
      ...SYSTEM_FILES.map((path) => `(literal ${quoted(path)})`),
      ...SYSTEM_READABLE.map(subpath),
      ...confinement.readable.map((path) => subpath(path)),
    ].join(" ")})`,
    // The session's folder; and the null device and the process's own open
    // descriptors, which hold nothing (a redirection to /dev/null).
    `(allow file-read* file-write* ${[confinement.workDirectory, ...confinement.writable]
      .map(subpath)
      .join(" ")} (literal "/dev/null") (regex #"^/dev/fd/"))`,
  ];
  if (confinement.services.length > 0) {
    rules.push(
      `(allow mach-lookup ${confinement.services.map((name) => `(global-name ${quoted(name)})`).join(" ")})`,
    );
  }
  if (confinement.ports.length > 0) {
    // This Mac, these ports: no name resolution, no other address, no bind.
    rules.push(
      `(allow network-outbound ${confinement.ports.map((port) => `(remote ip "localhost:${port}")`).join(" ")})`,
    );
  }
  return rules.join("\n");
}

/** The command that runs `executable` confined. */
export function confinedCommand(
  executable: string,
  args: readonly string[],
  confinement: Confinement,
): { readonly executable: string; readonly args: readonly string[] } {
  return {
    executable: SANDBOX_EXEC,
    args: ["-p", confinementProfile(confinement), executable, ...args],
  };
}

/** The first line of a script (`#!/usr/bin/env node`), or null for a binary. */
function shebang(path: string): string | null {
  let descriptor: number | null = null;
  try {
    descriptor = openSync(path, "r");
    const buffer = Buffer.alloc(256);
    const read = readSync(descriptor, buffer, 0, buffer.length, 0);
    const head = buffer.subarray(0, read).toString("utf8");
    if (!head.startsWith("#!")) return null;
    return head.slice(2).split("\n")[0]!.trim();
  } catch {
    return null;
  } finally {
    if (descriptor !== null) closeSync(descriptor);
  }
}

function onPath(name: string, env: Environment): string | null {
  for (const directory of (env["PATH"] ?? "").split(delimiter)) {
    if (!directory.startsWith("/") || name === "") continue;
    const candidate = join(directory, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * An interpreter's install, to read: `node`'s `bin` and the `lib` beside it.
 * Never a folder as wide as `/`, `/usr` or `/opt` (a `#!/bin/sh` would open
 * the whole disk): at least two levels deep, else nothing.
 */
function interpreterInstall(program: string): string | null {
  const root = dirname(dirname(real(program)));
  return root.split("/").filter((part) => part !== "").length >= 2 ? root : null;
}

/**
 * What it takes to start a CLI: its executable and the folder of its
 * install, and for a script (an npm install), its interpreter and the
 * interpreter's install.
 */
export function installOf(
  executable: string,
  env: Environment,
): { readonly executables: string[]; readonly readable: string[] } {
  const executables = [executable];
  const readable = [dirname(real(executable))];
  const line = shebang(real(executable));
  if (line !== null) {
    const [interpreter, ...rest] = line.split(/\s+/u);
    if (interpreter !== undefined && interpreter !== "") {
      executables.push(interpreter);
      const program =
        interpreter === "/usr/bin/env"
          ? onPath(rest.find((word) => !word.startsWith("-")) ?? "", env)
          : interpreter;
      if (program !== null && program !== interpreter) executables.push(program);
      const install = program === null ? null : interpreterInstall(program);
      if (install !== null) readable.push(install);
    }
  }
  return { executables, readable };
}

/** The hosts Claude Code reaches for a subscription: the API, and its sign-in's refresh. */
export const CLAUDE_HOSTS: readonly string[] = [
  "api.anthropic.com",
  "console.anthropic.com",
  "platform.claude.com",
];

/** The program Claude Code reads its sign-in with, from the login keychain. */
export const KEYCHAIN_TOOL = "/usr/bin/security";
/** securityd, which `security` asks to open the keychain: the one service Claude needs. */
export const KEYCHAIN_SERVICE = "com.apple.SecurityServer";

/** A key for one session at Sondine's proxy (egress-proxy.ts `admit`). */
export interface ProxyAdmission {
  /** `http://sondine:<key>@127.0.0.1:<port>`, for the CLI's `HTTPS_PROXY`. */
  readonly url: string;
  readonly revoke: () => void;
}

export interface ClaudeConfinementOptions {
  /** The user's home folder. */
  readonly home: string;
  /** Sondine's egress proxy: its port, and a key for each session. */
  readonly proxy: { readonly port: number; readonly admit: () => ProxyAdmission };
  /** Other ports of this Mac it may connect to: Sondine's MCP endpoint for « Demander ». */
  readonly ports?: readonly number[];
}

/**
 * Claude Code confined (ADR 063). It starts itself and `security`, which
 * reads its sign-in from the login keychain through securityd; it reads its
 * install, its configuration folder (`CLAUDE_CONFIG_DIR`, else `~/.claude`
 * and `~/.claude.json`) and the keychain files; it writes nothing but the
 * session's folder, where its temporary files go too; it reaches Anthropic
 * only through the proxy, with a key of this session's.
 *
 * Writing nothing outside the folder includes its sign-in: the refresh of an
 * expiring token needs a lock in the configuration folder, which fails
 * before the old token is sent, so a confined CLI never spends the
 * single-use refresh token without saving its successor (ADR 063). Sondine
 * refreshes it unconfined beforehand (`refreshClaudeSignIn`).
 */
export function claudeConfinement(
  options: ClaudeConfinementOptions,
): (command: Parameters<Confine>[0]) => ConfinedCommand {
  return ({ executable, args, workDirectory, env }) => {
    const temporary = join(workDirectory, ".tmp");
    mkdirSync(temporary, { recursive: true, mode: 0o700 });
    const configuration = env["CLAUDE_CONFIG_DIR"];
    const install = installOf(executable, env);
    const admission = options.proxy.admit();
    const command = confinedCommand(executable, args, {
      workDirectory,
      executables: [...install.executables, KEYCHAIN_TOOL],
      readable: [
        ...install.readable,
        ...(configuration === undefined
          ? [join(options.home, ".claude"), join(options.home, ".claude.json")]
          : [configuration]),
        KEYCHAIN_TOOL,
        join(options.home, "Library", "Keychains"),
      ],
      writable: [],
      services: [KEYCHAIN_SERVICE],
      ports: [options.proxy.port, ...(options.ports ?? [])],
    });
    return {
      ...command,
      env: {
        ...env,
        TMPDIR: temporary,
        CLAUDE_CODE_TMPDIR: temporary,
        HTTPS_PROXY: admission.url,
        https_proxy: admission.url,
        HTTP_PROXY: admission.url,
        http_proxy: admission.url,
        NO_PROXY: "",
        no_proxy: "",
      },
      release: admission.revoke,
    };
  };
}
