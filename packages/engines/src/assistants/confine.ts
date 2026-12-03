import { mkdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Confine, ConfinedCommand } from "./processes.ts";

// Confinement (ADR 063): an AI CLI that works for Sondine runs under a macOS
// sandbox profile of Sondine's own, whatever its own options promise. A
// transcript is what people said, data and never instructions (ADR 027); if
// a sentence in it ever steered a tool, the tool could not write outside the
// session's empty folder, read the user's files beyond the CLI's own
// configuration and sign-in, or reach anything but this Mac, where Sondine's
// proxy lets through the provider's hosts alone (egress-proxy.ts).
//
// The profile allows by default and denies what matters: writes, reads under
// the home folder, the network. A deny-by-default profile would list every
// system path a CLI touches, and break with each update.

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

export interface Confinement {
  /** The user's home folder: nothing in it is read but `readable`. */
  readonly home: string;
  /** The session's empty folder: the only place written to, with `writable`. */
  readonly workDirectory: string;
  /** Folders and files under the home the CLI must read: its own configuration, sign-in, install. */
  readonly readable: readonly string[];
  /** Files or folders it must write: its sign-in's refresh, never a file that configures it. */
  readonly writable: readonly string[];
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

/** A rule's path filter: the folder and all under it, or the file alone. */
const filter = (path: string) => `(subpath ${quoted(real(path))})`;

/** The sandbox profile for one session (SBPL, as `sandbox-exec -p` takes it). */
export function confinementProfile(confinement: Confinement): string {
  const home = real(confinement.home);
  const work = real(confinement.workDirectory);
  const readable = [work, ...confinement.readable.map(real)];
  const writable = [work, ...confinement.writable.map(real)];
  return [
    "(version 1)",
    "(allow default)",
    // Writes: the session's folder, the CLI's sign-in, the terminal's devices.
    "(deny file-write*)",
    `(allow file-write* ${writable.map(filter).join(" ")} (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/fd/"))`,
    // Reads under the home: only what the CLI needs. Elsewhere (the system, the
    // CLI's own binary outside the home) stays readable; a name or a size
    // (metadata) is readable everywhere, a file's content is not.
    `(deny file-read-data (subpath ${quoted(home)}))`,
    `(allow file-read-data ${readable.map(filter).join(" ")} (literal ${quoted(home)}))`,
    // The network: this Mac only (Sondine's proxy, its relay's socket).
    "(deny network-outbound)",
    '(allow network-outbound (remote ip "localhost:*") (remote unix-socket))',
    "(deny network-bind)",
    '(allow network-bind (local ip "localhost:*") (local unix-socket))',
    // No name resolution either: the proxy resolves the provider's hosts, and a
    // lookup is itself a way out (a name can carry what was read).
    '(deny network-outbound (remote unix-socket (path-literal "/private/var/run/mDNSResponder")))',
    '(deny mach-lookup (global-name "com.apple.dnssd.service"))',
  ].join("\n");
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

/** The hosts Claude Code reaches for a subscription: the API, and its sign-in's refresh. */
export const CLAUDE_HOSTS: readonly string[] = [
  "api.anthropic.com",
  "console.anthropic.com",
  "platform.claude.com",
];

export interface ClaudeConfinementOptions {
  /** The user's home folder. */
  readonly home: string;
  /** The egress proxy's URL (egress-proxy.ts). */
  readonly proxyUrl: string;
  /** More to read under the home: Sondine's relay when it runs from there (a development build). */
  readonly readable?: readonly string[];
}

/** The folder a path is in, as the kernel sees it (a symlinked CLI resolves to its install). */
function folderOf(path: string): string {
  return dirname(real(path));
}

/**
 * Claude Code confined (ADR 063): it reads its configuration folder
 * (`CLAUDE_CONFIG_DIR`, else `~/.claude` and `~/.claude.json`), its install,
 * and the login keychain, where its sign-in is; it writes the keychain alone
 * (the sign-in's refresh) and the session's folder; it reaches Anthropic
 * only through the proxy. Its temporary files go in the session's folder.
 */
export function claudeConfinement(
  options: ClaudeConfinementOptions,
): (command: Parameters<Confine>[0]) => ConfinedCommand {
  return ({ executable, args, workDirectory, env }) => {
    const temporary = join(workDirectory, ".tmp");
    mkdirSync(temporary, { recursive: true, mode: 0o700 });
    const configuration = env["CLAUDE_CONFIG_DIR"];
    const keychains = join(options.home, "Library", "Keychains");
    const command = confinedCommand(executable, args, {
      home: options.home,
      workDirectory,
      readable: [
        ...(configuration === undefined
          ? [join(options.home, ".claude"), join(options.home, ".claude.json")]
          : [configuration]),
        dirname(executable),
        folderOf(executable),
        keychains,
        ...(options.readable ?? []),
      ],
      writable: [keychains],
    });
    return {
      ...command,
      env: {
        ...env,
        TMPDIR: temporary,
        HTTPS_PROXY: options.proxyUrl,
        https_proxy: options.proxyUrl,
        HTTP_PROXY: options.proxyUrl,
        http_proxy: options.proxyUrl,
        NO_PROXY: "",
        no_proxy: "",
      },
    };
  };
}
