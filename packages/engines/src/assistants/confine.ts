import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, delimiter, dirname, join, resolve } from "node:path";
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
 * away (Claude Code 2.1.322, `initialize` and a turn): the frameworks
 * (`/System/Library`) and the shared library cache (its cryptexes), the
 * data under `/usr/share` (ICU's, the time zones' names) and the time zone
 * database, without which the CLI never answers. Not the rest of `/System`:
 * its volumes hold the Mac's identity (activation, NVRAM) and logs.
 * Nothing of the user's.
 */
export const SYSTEM_READABLE: readonly string[] = [
  "/System/Library",
  "/System/Cryptexes",
  "/System/Volumes/Preboot/Cryptexes",
  "/usr/share",
  "/private/var/db/timezone",
];
/** The root folder's own entry: without it, Claude Code never answers. */
const SYSTEM_FILES: readonly string[] = ["/"];

/**
 * The system settings (sysctl) a CLI may read, by name (a trailing `*`, by
 * prefix): never another process's (`kern.procargs2`, `kern.proc.*`: its
 * arguments and environment), never the machine's identity. Measured with
 * Claude Code 2.1.322, from the 80 or so names of Apple's own container
 * profile taken away one by one: it needs the page size alone; codex
 * 0.171.0, agy 1.5.16 and opencode 2.3.2 none more.
 */
export const SYSCTL_READABLE: readonly string[] = ["hw.pagesize_compat"];

/** The services a process asks for its preferences: their read is held to its domains. */
const CFPREFS_SERVICES: readonly string[] = [
  "com.apple.cfprefsd.daemon",
  "com.apple.cfprefsd.agent",
];

export interface Confinement {
  /** The session's empty folder: the only place written to, with `writable`. */
  readonly workDirectory: string;
  /** The programs the CLI may start: itself, and for a script its interpreter. */
  readonly executables: readonly string[];
  /** Folders to read, all under them, besides the system's: the CLI's install. */
  readonly readable: readonly string[];
  /** Single files to read: an executable whose folder is too wide to open (`~/bin/claude`). */
  readonly readableFiles?: readonly string[];
  /** Single paths whose metadata alone it may read, each measured (Codex: the `/etc` link). */
  readonly metadata?: readonly string[];
  /** Files or folders to write besides the session's folder. Empty for every CLI so far. */
  readonly writable: readonly string[];
  /** The system services (Mach names) the CLI may ask, each measured. */
  readonly services: readonly string[];
  /**
   * The preference domains it may read through `cfprefsd` (with its two
   * services), each measured: only its own (Codex: `com.openai.codex`, an
   * administrator's settings). No other app's preferences.
   */
  readonly preferences?: readonly string[];
  /** The ports on this Mac it may connect to: Sondine's proxy, nothing else. */
  readonly ports: readonly number[];
  /** Whether it may start a process of its own (fork): Antigravity's keychain read does; a probe's shell does. */
  readonly fork?: boolean;
  /**
   * Whether it may listen on IPv4, any port, and be reached from this Mac
   * alone: `agy` serves itself on 127.0.0.1 (its language server), and never
   * starts without (measured, 1.5.16).
   */
  readonly listen?: boolean;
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

/** Every folder above `path`, up to `/`. */
function ancestors(path: string): string[] {
  const found: string[] = [];
  let current = path;
  while (current !== "/") {
    current = dirname(current);
    found.push(current);
  }
  return found;
}

/** Where a path's metadata may be read: what is read or written, the programs, and the way to them. */
function metadataFilters(confinement: Confinement): string[] {
  const folders = [
    ...SYSTEM_READABLE,
    ...confinement.readable,
    confinement.workDirectory,
    ...confinement.writable,
  ].map(real);
  const files = [
    ...confinement.executables,
    ...(confinement.readableFiles ?? []),
    ...(confinement.metadata ?? []),
  ].flatMap((path) => [...new Set([resolve(path), real(path)])]);
  const above = new Set([...folders, ...files].flatMap(ancestors));
  // A link on the way is read where the kernel finds it: under its parent's
  // real path, its own name kept (`/private/var/…/current`, a link to a folder).
  for (const path of [...files, ...above]) {
    if (path !== "/") above.add(join(real(dirname(path)), basename(path)));
  }
  return [
    ...folders.map((folder) => `(subpath ${quoted(folder)})`),
    ...[...new Set([...files, ...above])].map((path) => `(literal ${quoted(path)})`),
  ];
}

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
    // Said again, as these are the ways to another process's environment or
    // the machine's identity: what follows allows only parts of them.
    "(deny process-info* sysctl-read iokit-get-properties iokit-open)",
    // Programs: the CLI and what it runs, by exact path. A shell, curl, or
    // anything a steered tool would start is refused before it runs.
    `(allow process-exec ${confinement.executables.flatMap(literals).join(" ")})`,
    ...(confinement.fork === true ? ["(allow process-fork)"] : []),
    // Its own process alone (without it, Claude Code never answers).
    "(allow process-info* (target self))",
    `(allow sysctl-read ${SYSCTL_READABLE.map((name) =>
      name.endsWith("*")
        ? `(sysctl-name-prefix ${quoted(name.slice(0, -1))})`
        : `(sysctl-name ${quoted(name)})`,
    ).join(" ")})`,
    // A name or a size (a path's metadata) only where it reads or writes,
    // the programs it starts, and the folders on their way: without the
    // programs' paths as given, no answer; anywhere, it would name any file
    // of the disk from its number (`fsgetpath`).
    `(allow file-read-metadata ${metadataFilters(confinement).join(" ")})`,
    `(allow file-read* ${[
      ...SYSTEM_FILES.map((path) => `(literal ${quoted(path)})`),
      ...SYSTEM_READABLE.map(subpath),
      ...confinement.readable.map((path) => subpath(path)),
      ...(confinement.readableFiles ?? []).flatMap(literals),
    ].join(" ")})`,
    // The session's folder; and the null device and the process's own open
    // descriptors, which hold nothing (a redirection to /dev/null).
    `(allow file-read* file-write* ${[confinement.workDirectory, ...confinement.writable]
      .map(subpath)
      .join(" ")} (literal "/dev/null") (regex #"^/dev/fd/"))`,
    // Inside the folder, not the folder itself: it cannot be removed and
    // put back as a link to elsewhere (measured: without this, a confined
    // process emptied it, removed it and planted the link).
    `(deny file-write* (literal ${quoted(real(confinement.workDirectory))}))`,
  ];
  if (confinement.services.length > 0) {
    rules.push(
      `(allow mach-lookup ${confinement.services.map((name) => `(global-name ${quoted(name)})`).join(" ")})`,
    );
  }
  if ((confinement.preferences ?? []).length > 0) {
    rules.push(
      `(allow mach-lookup ${CFPREFS_SERVICES.map((name) => `(global-name ${quoted(name)})`).join(" ")})`,
      `(allow user-preference-read ${(confinement.preferences ?? []).map((domain) => `(preference-domain ${quoted(domain)})`).join(" ")})`,
      // cfprefsd's change counter, read only: without it, no preference is read (measured).
      '(allow ipc-posix-shm-read* (ipc-posix-name-prefix "apple.cfprefs."))',
    );
  }
  if (confinement.ports.length > 0) {
    // This Mac's IPv4 loopback, these ports, TCP: what Sondine listens on
    // (127.0.0.1). Not `ip`, which opens [::1] on the same port too, where
    // another program may listen (measured). No name resolution, no other
    // address, no bind.
    rules.push(
      `(allow network-outbound ${confinement.ports.map((port) => `(remote tcp4 "localhost:${port}")`).join(" ")})`,
    );
  }
  if (confinement.listen === true) {
    // IPv4 alone (`tcp4`, not [::1]), and connections from this Mac alone.
    // The sandbox's « localhost » is this Mac's addresses, not 127.0.0.1:
    // it cannot refuse a bind on 0.0.0.0 (measured); `agy` binds 127.0.0.1
    // (`test:providers` checks it), and inbound connections are held to this
    // Mac's addresses.
    rules.push(
      '(allow network-bind network-inbound (local tcp4 "localhost:*"))',
      '(deny network-inbound (remote tcp4 "*:*"))',
      '(allow network-inbound (remote tcp4 "localhost:*"))',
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
 * Folders too wide to open whole, whatever lies under them: the user's
 * home and what holds it, their own bin folders, the shared install
 * prefixes. A CLI or an interpreter that lives right in one gets its own
 * file alone.
 */
function tooWide(folder: string, home: string | undefined): boolean {
  const homes = home === undefined || home === "" ? [] : [real(home), resolve(home)];
  const wide = new Set([
    "/",
    "/usr",
    "/usr/bin",
    "/usr/local",
    "/usr/local/bin",
    "/usr/local/lib",
    "/opt",
    "/opt/homebrew",
    "/opt/homebrew/bin",
    "/opt/local",
    "/opt/local/bin",
    "/bin",
    "/sbin",
    "/Users",
    "/private",
    ...homes.flatMap((path) => [
      path,
      ...ancestors(path),
      join(path, ".local"),
      join(path, ".local", "bin"),
      join(path, ".local", "share"),
      join(path, "bin"),
    ]),
  ]);
  return wide.has(folder) || folder.split("/").filter((part) => part !== "").length < 2;
}

/**
 * The paths a link to a program goes through, each as its link names it
 * (`~/.local/bin/codex` → `~/.codex/packages/standalone/current/bin/codex`,
 * whose `current` is a link too): the kernel reads each on the way, and the
 * profile names them, or the program never starts. Ten at most.
 */
function linkChain(path: string): string[] {
  const chain: string[] = [];
  let current = resolve(path);
  for (let step = 0; step < 10; step += 1) {
    let target: string;
    try {
      if (!lstatSync(current).isSymbolicLink()) break;
      target = readlinkSync(current);
    } catch {
      break;
    }
    current = resolve(dirname(current), target);
    chain.push(current);
  }
  return chain;
}

/**
 * What it takes to start a CLI: its executable and the folder of its
 * install, and for a script (an npm install), its interpreter and the
 * interpreter's install (`node`'s, its `bin` and `lib`). A folder too wide
 * (`tooWide`) is never opened: the program's own file is, alone.
 */
export function installOf(
  executable: string,
  env: Environment,
): {
  readonly executables: string[];
  readonly readable: string[];
  readonly readableFiles: string[];
} {
  const home = env["HOME"];
  const executables = [executable, ...linkChain(executable)];
  const readable: string[] = [];
  const readableFiles: string[] = [];
  const open = (folder: string, file: string) => {
    if (tooWide(folder, home)) readableFiles.push(file);
    else readable.push(folder);
  };
  open(dirname(real(executable)), real(executable));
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
      if (program !== null) open(dirname(dirname(real(program))), real(program));
    }
  }
  return { executables, readable, readableFiles };
}

/** The parent of every confined run's folder: Sondine's, the user's, never written to by a run. */
export const CONFINED_PARENT = join(tmpdir(), "app.sondine.confined");

/** A real folder of this user's, not a link to one, that nobody else may enter. */
function ownFolder(path: string): boolean {
  try {
    const stats = lstatSync(path);
    return (
      stats.isDirectory() &&
      !stats.isSymbolicLink() &&
      (stats.mode & 0o077) === 0 &&
      (process.getuid === undefined || stats.uid === process.getuid())
    );
  } catch {
    return false;
  }
}

/**
 * A new folder for one confined run, never one used before (ADR 063): made
 * under `parent`, which a run cannot write, rename or replace; checked as a
 * real folder of the user's own, by its real path, just before the profile
 * names it. A run that replaced its folder could otherwise hand the next
 * one whatever its link points to. Its name carries this process's id, so
 * a later start can tell a crashed core's folders (`sweepConfinedFolders`).
 */
export function newConfinedFolder(parent: string = CONFINED_PARENT): string {
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (!ownFolder(parent)) throw new Error("confined-parent-not-a-folder");
  const folder = realpathSync(mkdtempSync(join(parent, `run-${process.pid}-`)));
  if (!ownFolder(folder)) throw new Error("confined-folder-not-a-folder");
  return folder;
}

/** Makes a folder's own entries removable again, following no link: a run may have locked them. */
function unlock(folder: string): void {
  // User flags (`uchg`) first, on the folder and all inside, links themselves untouched.
  try {
    execFileSync("/usr/bin/chflags", ["-R", "-P", "0", folder], { stdio: "ignore" });
  } catch {
    // What it could not change, the retry will tell.
  }
  const walk = (path: string) => {
    let stats;
    try {
      stats = lstatSync(path);
    } catch {
      return;
    }
    if (stats.isSymbolicLink() || !stats.isDirectory()) return;
    try {
      chmodSync(path, 0o700);
    } catch {
      return;
    }
    let names: string[] = [];
    try {
      names = readdirSync(path);
    } catch {
      return;
    }
    for (const name of names) walk(join(path, name));
  };
  walk(folder);
}

/**
 * Removes a run's folder without ever following a link, and never throws:
 * when it is no longer a real folder (a run replaced it), nothing is
 * removed (`not-a-folder`); when a run locked what is inside (`chmod 000`,
 * `chflags uchg`), it unlocks it, following no link, and tries once more
 * (`stuck` if that fails too). The caller logs any but `removed`/`gone`.
 */
export function removeConfinedFolder(
  folder: string,
): "removed" | "gone" | "not-a-folder" | "stuck" {
  try {
    lstatSync(folder);
  } catch {
    return "gone";
  }
  if (!ownFolder(folder)) return "not-a-folder";
  // `rm` unlinks the links inside, never what they point to.
  try {
    rmSync(folder, { recursive: true, force: true });
    return "removed";
  } catch {
    unlock(folder);
    try {
      rmSync(folder, { recursive: true, force: true });
      return "removed";
    } catch {
      return "stuck";
    }
  }
}

/**
 * At a core's start: removes the folders of runs whose process is gone (a
 * crash), never another live core's (a development build's and the
 * installed app's share the parent), never through a link.
 */
export function sweepConfinedFolders(parent: string = CONFINED_PARENT): number {
  if (!ownFolder(parent)) return 0;
  let swept = 0;
  for (const name of readdirSync(parent)) {
    const pid = Number(/^run-(\d+)-/u.exec(name)?.[1] ?? Number.NaN);
    if (!Number.isInteger(pid) || pid === process.pid || alive(pid)) continue;
    if (removeConfinedFolder(join(parent, name)) === "removed") swept += 1;
  }
  return swept;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: alive, someone else's.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * The hosts a confined Claude Code reaches: the API alone. Its sign-in's
 * refresh (`platform.claude.com`) happens outside the confinement, and a
 * whole turn asks nothing else (measured with 2.1.322 and a proxy that
 * listed every host asked: none but the API).
 */
export const CLAUDE_HOSTS: readonly string[] = ["api.anthropic.com"];

/** A key for one session at Sondine's proxy (egress-proxy.ts `admit`). */
export interface ProxyAdmission {
  /** `http://sondine:<key>@127.0.0.1:<port>`, for the CLI's `HTTPS_PROXY`. */
  readonly url: string;
  readonly revoke: () => void;
}

export interface ClaudeConfinementOptions {
  /** Sondine's egress proxy: its port, and a key for each session. */
  readonly proxy: { readonly port: number; readonly admit: () => ProxyAdmission };
  /** Other ports of this Mac it may connect to: Sondine's MCP endpoint for « Demander ». */
  readonly ports?: readonly number[];
  /** Where each run's new folder is made (`CONFINED_PARENT`; another only in tests). */
  readonly parent?: string;
  /** A run's folder could not be removed when it ended: left as it is, for this reason. */
  readonly cleanupRefused?: (reason: "not-a-folder" | "stuck") => void;
  /**
   * The sign-in's access token, read by Sondine outside the confinement
   * (`readClaudeAccessToken`), never its refresh token. The CLI reads it once
   * from an inherited descriptor (`CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR`),
   * never from its environment, which another program of the user's can
   * read. Absent, it has none.
   */
  readonly accessToken?: string | null;
}

/** The descriptor the access token is written on, once, then closed. */
export const TOKEN_DESCRIPTOR = 3;

/**
 * Claude Code confined (ADR 063). It starts itself alone; it reads its
 * install and nothing of the user's: its configuration folder is a new
 * empty one inside the session's folder (`CLAUDE_CONFIG_DIR`), so neither
 * the user's settings nor `.credentials.json` and its refresh token are in
 * reach; it writes nothing but the session's folder, where its temporary
 * files go too; it asks no system service; it reaches Anthropic's API only
 * through the proxy, with a key of this session's.
 *
 * Its sign-in comes from Sondine: the access token alone, on a descriptor
 * it reads once (measured with 2.1.322: it takes it, sends it as a Bearer,
 * writes it nowhere). It reaches no keychain (where `security` would hand a
 * steered tool any item that trusts it), holds no refresh token, and so
 * never renews or spends one: Sondine refreshes it unconfined beforehand
 * (`refreshClaudeSignIn`).
 */
export function claudeConfinement(
  options: ClaudeConfinementOptions,
): (command: Parameters<Confine>[0]) => ConfinedCommand {
  return ({ executable, args, env }) => {
    // A folder of its own, new: never the caller's, never one used before.
    const workDirectory = newConfinedFolder(options.parent);
    // Whatever fails before the command is handed back gives back what was
    // opened: the proxy's key, and the folder.
    let admission: ProxyAdmission | null = null;
    try {
      const temporary = join(workDirectory, ".tmp");
      mkdirSync(temporary, { mode: 0o700 });
      // A configuration of its own, empty.
      const configuration = join(workDirectory, ".claude-config");
      mkdirSync(configuration, { mode: 0o700 });
      const install = installOf(executable, env);
      admission = options.proxy.admit();
      const admitted = admission;
      const command = confinedCommand(executable, args, {
        workDirectory,
        executables: install.executables,
        readable: install.readable,
        readableFiles: install.readableFiles,
        writable: [],
        services: [],
        ports: [options.proxy.port, ...(options.ports ?? [])],
      });
      // No sign-in of the environment's: only Sondine's, on the descriptor.
      const {
        CLAUDE_CODE_OAUTH_TOKEN: _token,
        CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR: _descriptor,
        ...rest
      } = env;
      const token = options.accessToken ?? null;
      const direct = (options.ports ?? []).map((port) => `127.0.0.1:${port}`).join(",");
      return {
        ...command,
        env: {
          ...rest,
          CLAUDE_CONFIG_DIR: configuration,
          ...(token === null
            ? {}
            : { CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR: String(TOKEN_DESCRIPTOR) }),
          TMPDIR: temporary,
          CLAUDE_CODE_TMPDIR: temporary,
          HTTPS_PROXY: admitted.url,
          https_proxy: admitted.url,
          HTTP_PROXY: admitted.url,
          http_proxy: admitted.url,
          // Everything through the proxy, but Sondine's own ports on this Mac
          // (« Demander »'s MCP endpoint), each by its exact address: through
          // the proxy, which lets no local address through, the session would
          // start without Sondine's tools (measured, 2.1.322).
          NO_PROXY: direct,
          no_proxy: direct,
        },
        cwd: workDirectory,
        ...(token === null ? {} : { secret: token }),
        // Never throws: a run that blocked its own cleanup costs a log line.
        release: () => {
          admitted.revoke();
          const removed = removeConfinedFolder(workDirectory);
          if (removed === "not-a-folder" || removed === "stuck") options.cleanupRefused?.(removed);
        },
      };
    } catch (error) {
      admission?.revoke();
      const removed = removeConfinedFolder(workDirectory);
      if (removed === "not-a-folder" || removed === "stuck") options.cleanupRefused?.(removed);
      throw error;
    }
  };
}

/**
 * The hosts a confined Codex reaches: ChatGPT's backend, where a ChatGPT
 * sign-in's requests go. Its sign-in's renewal (`auth.openai.com`) happens
 * outside the confinement (`refreshCodexSignIn`).
 */
export const CODEX_HOSTS: readonly string[] = ["chatgpt.com"];

/**
 * An administrator's policy for Codex, which it reads at every start
 * (`/etc/codex/requirements.toml`; `/etc` is a link to `/private/etc`):
 * refused, Codex never starts (measured, 0.171.0). Nothing of the user's;
 * absent on most Macs.
 */
const CODEX_REQUIREMENTS: readonly string[] = [
  "/etc/codex/requirements.toml",
  "/private/etc/codex/requirements.toml",
];

/**
 * The roots a confined Codex trusts: macOS's own bundle (`/etc/ssl/cert.pem`,
 * a link's target in `/private/etc`), given as `SSL_CERT_FILE`, which
 * replaces the system's store in Codex (`codex-rs/http-client`). Without it,
 * Codex asks the Security framework for the system's roots, which the
 * profile refuses (no `trustd`, no `securityd`: no keychain), gets none, and
 * every handshake fails (measured, 0.171.0). Roots the user or their company
 * added (a TLS inspection proxy) are not in it.
 */
export const CODEX_ROOTS = "/etc/ssl/cert.pem";

export interface CodexConfinementOptions {
  /** Sondine's egress proxy: its port, and a key for each run. */
  readonly proxy: { readonly port: number; readonly admit: () => ProxyAdmission };
  /** Other ports of this Mac it may connect to, directly: only a test's imitation of the backend. */
  readonly ports?: readonly number[];
  /** The roots it trusts (`CODEX_ROOTS`; another bundle only in tests, a test authority's). */
  readonly roots?: string;
  /** Where each run's new folder is made (`CONFINED_PARENT`; another only in tests). */
  readonly parent?: string;
  /** A run's folder could not be removed when it ended: left as it is, for this reason. */
  readonly cleanupRefused?: (reason: "not-a-folder" | "stuck") => void;
  /**
   * The ChatGPT sign-in's access token and account, read by Sondine outside
   * the confinement (`codexSignInRefresher`), never the refresh token: written
   * as a throwaway `CODEX_HOME/auth.json` (`codexAuthFile`), mode 0600, in the
   * run's folder, removed with it. Absent, it has none.
   */
  readonly authFile?: string | null;
  /**
   * « Demander »'s alone (ADR 063): code mode's host may run, the one way an
   * MCP server's tools reach a `code_mode_only` model. Its binary, by the
   * links Codex looks it up through (next to the `codex` launched), may be
   * started, and the run may fork; nothing else is added. Never the journal's.
   */
  readonly codeModeHost?: boolean;
}

/** Code mode's host, as Codex names it next to itself. */
export const CODEX_CODE_MODE_HOST = "codex-code-mode-host";

/**
 * Code mode's host, as Codex starts it: next to the `codex` launched
 * (measured, 0.171.0: by its path, not the binary's). « Demander » launches
 * the binary itself, so the host is the one of its install, whatever links
 * led to it (`~/.local/bin`, Homebrew's `/opt/homebrew/bin`, which links
 * `codex` alone). Null when no such file is there, a link included:
 * « Demander » is not offered then.
 */
export function codexCodeModeHost(executable: string): string | null {
  const host = join(dirname(real(executable)), CODEX_CODE_MODE_HOST);
  try {
    return lstatSync(host).isFile() ? host : null;
  } catch {
    return null;
  }
}

/**
 * Codex confined (ADR 063), as Claude is: it starts itself alone, reads its
 * install and nothing of the user's, writes nothing but the run's folder,
 * asks no system service, and reaches ChatGPT only through the proxy, with
 * a key of this run's. Its `CODEX_HOME` is a new folder inside the run's:
 * the user's configuration, sessions and refresh token are out of reach;
 * what Codex keeps there (its logs, memories, an installation id) is new
 * each run, and removed with it. It never renews the token: Sondine hands
 * it one that lasts (`CODEX_FRESH_MARGIN_MS`).
 */
export function codexConfinement(
  options: CodexConfinementOptions,
): (command: Parameters<Confine>[0]) => ConfinedCommand {
  return ({ executable, args, env }) => {
    const roots = options.roots ?? CODEX_ROOTS;
    // The bundle by its path and its real one: the kernel reads the link's target.
    const rootsFiles = [...new Set([resolve(roots), real(roots)])];
    const workDirectory = newConfinedFolder(options.parent);
    // Whatever fails before the command is handed back gives back what was
    // opened: the proxy's key, and the folder with the sign-in, written last.
    let admission: ProxyAdmission | null = null;
    try {
      const temporary = join(workDirectory, ".tmp");
      mkdirSync(temporary, { mode: 0o700 });
      const home = join(workDirectory, ".codex-home");
      mkdirSync(home, { mode: 0o700 });
      const install = installOf(executable, env);
      const found = options.codeModeHost === true ? codexCodeModeHost(executable) : undefined;
      if (found === null) throw new Error("codex-code-mode-host-missing");
      const host = found === undefined ? [] : [found];
      admission = options.proxy.admit();
      const admitted = admission;
      // « Demander » launches the binary itself: Codex then looks for its host next to it.
      const launched = found === undefined ? executable : real(executable);
      const command = confinedCommand(launched, args, {
        workDirectory,
        executables: [...install.executables, ...host],
        readable: install.readable,
        readableFiles: [...install.readableFiles, ...host, ...CODEX_REQUIREMENTS, ...rootsFiles],
        ...(options.codeModeHost === true ? { fork: true } : {}),
        writable: [],
        services: [],
        // Its administrator's settings (MDM): without them, it never starts (measured, 0.171.0).
        preferences: ["com.openai.codex"],
        ports: [options.proxy.port, ...(options.ports ?? [])],
      });
      // No sign-in of the environment's: only the run's own `CODEX_HOME`.
      const {
        CODEX_API_KEY: _key,
        OPENAI_API_KEY: _openai,
        CODEX_ACCESS_TOKEN: _token,
        // Roots of the environment's: only Sondine's bundle, which the profile lets it read.
        CODEX_CA_CERTIFICATE: _ca,
        SSL_CERT_FILE: _file,
        SSL_CERT_DIR: _dir,
        ...rest
      } = env;
      // A test's imitation, reached directly: Codex's client takes a host, not
      // `host:port` (measured, 0.171.0); the profile still holds it to the
      // ports listed. None in production.
      const direct = (options.ports ?? []).length > 0 ? "127.0.0.1" : "";
      // The sign-in, last: nothing after it can fail before the command is handed back.
      if (options.authFile != null) {
        writeFileSync(join(home, "auth.json"), options.authFile, { mode: 0o600, flag: "wx" });
      }
      return {
        ...command,
        env: {
          ...rest,
          CODEX_HOME: home,
          SSL_CERT_FILE: roots,
          TMPDIR: temporary,
          HTTPS_PROXY: admitted.url,
          https_proxy: admitted.url,
          HTTP_PROXY: admitted.url,
          http_proxy: admitted.url,
          NO_PROXY: direct,
          no_proxy: direct,
        },
        cwd: workDirectory,
        release: () => {
          admitted.revoke();
          const removed = removeConfinedFolder(workDirectory);
          if (removed === "not-a-folder" || removed === "stuck") options.cleanupRefused?.(removed);
        },
      };
    } catch (error) {
      admission?.revoke();
      const removed = removeConfinedFolder(workDirectory);
      if (removed === "not-a-folder" || removed === "stuck") options.cleanupRefused?.(removed);
      throw error;
    }
  };
}

/** What `antigravityConfinement` needs of the pass's gate (antigravity-gate.ts). */
export interface AntigravityGateHandle {
  readonly port: number;
  readonly baseUrl: string;
  readonly proxyUrl: string;
  readonly certificate: string;
  readonly close: () => Promise<void>;
}

/**
 * The keychain's helper `agy` reads its sign-in with (go-keyring runs it):
 * the one program it may start.
 */
export const ANTIGRAVITY_KEYCHAIN_TOOL = "/usr/bin/security";

/** The name resolution `agy` needs for its own server (`localhost`), read-only. */
const HOSTS_FILES: readonly string[] = ["/etc/hosts", "/private/etc/hosts"];

/** Variables of the environment a confined `agy` never gets: other sign-ins, other ways out, other roots. */
const ANTIGRAVITY_DROPPED = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "GEMINI_HOME",
  "CLOUD_CODE_URL",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "SSH_CONNECTION",
  "BROWSER",
  "NO_PROXY",
  "no_proxy",
  "ALL_PROXY",
  "all_proxy",
]);

export interface AntigravityConfinementOptions {
  /** Starts the pass's gate (`startAntigravityGate`): its port, its URLs and its certificate. */
  readonly gate: () => Promise<AntigravityGateHandle>;
  /** The user's keychains (`~/Library/Keychains`), read through `security` for the sign-in. */
  readonly keychains?: string;
  /** Where each run's new folder is made (`CONFINED_PARENT`; another only in tests). */
  readonly parent?: string;
  /** A run's folder could not be removed when it ended: left as it is, for this reason. */
  readonly cleanupRefused?: (reason: "not-a-folder" | "stuck") => void;
  /** A gate that would not close: logged, never thrown. */
  readonly gateCloseFailed?: () => void;
}

/**
 * Antigravity's CLI confined (ADR 063), as Codex is, with what `agy` 1.5.16
 * was measured to need besides:
 *
 * - a home of the run's own (`HOME`): `agy`'s `.gemini` (its settings, the
 *   journal's agent, its logs and conversations) is new each run, removed
 *   with it; the user's `~/.gemini` is out of reach;
 * - its sign-in from the user's keychain, which it reads by running
 *   `security` (go-keyring): that one program may start, with a fork, the
 *   keychains may be read (the run's `Library/Keychains` is a link to them),
 *   and `com.apple.SecurityServer` may be asked. The token is never in a
 *   file; `agy` renews it there itself, through the gate. No model may run
 *   anything: the gate lets through no request that offers a tool beyond
 *   the pass's list;
 * - its own server on the loopback (`listen`), which needs `/etc/hosts`;
 * - the gate alone as a way out, on its port: the service in plain HTTP
 *   (`CLOUD_CODE_URL`), the sign-in's two hosts through its proxy with the
 *   pass's key (`HTTPS_PROXY`), trusted through the pass's certificate
 *   (`SSL_CERT_FILE`, in the run's folder; its key never leaves the gate's
 *   memory). Its updater, its telemetry and every other host are refused.
 *
 * The gate is the pass's: started here, closed by `release`.
 */
export function antigravityConfinement(
  options: AntigravityConfinementOptions,
): (command: Parameters<Confine>[0]) => Promise<ConfinedCommand> {
  return async ({ executable, args, env }) => {
    const workDirectory = newConfinedFolder(options.parent);
    let gate: AntigravityGateHandle | null = null;
    const closeGate = (open: AntigravityGateHandle | null) => {
      open?.close().catch(() => options.gateCloseFailed?.());
    };
    try {
      const temporary = join(workDirectory, ".tmp");
      mkdirSync(temporary, { mode: 0o700 });
      const home = join(workDirectory, "home");
      mkdirSync(join(home, ".gemini", "config", "agents"), { recursive: true, mode: 0o700 });
      mkdirSync(join(home, "Library"), { mode: 0o700 });
      const keychains =
        options.keychains ?? join(env["HOME"] ?? "/var/empty", "Library", "Keychains");
      // `security` finds the login keychain under HOME: the run's home leads it there.
      symlinkSync(keychains, join(home, "Library", "Keychains"));
      const install = installOf(executable, env);
      gate = await options.gate();
      const opened = gate;
      const certificate = join(workDirectory, "gate.pem");
      writeFileSync(certificate, opened.certificate, { mode: 0o600, flag: "wx" });
      const command = confinedCommand(executable, args, {
        workDirectory,
        executables: [...install.executables, ANTIGRAVITY_KEYCHAIN_TOOL],
        readable: [...install.readable, keychains],
        readableFiles: [...install.readableFiles, ...HOSTS_FILES],
        fork: true,
        listen: true,
        writable: [],
        services: ["com.apple.SecurityServer"],
        ports: [opened.port],
      });
      const rest: Record<string, string> = {};
      for (const [name, value] of Object.entries(env)) {
        if (!ANTIGRAVITY_DROPPED.has(name) && !name.startsWith("AGY_")) rest[name] = value;
      }
      return {
        ...command,
        env: {
          ...rest,
          HOME: home,
          TMPDIR: temporary,
          CLOUD_CODE_URL: opened.baseUrl,
          HTTPS_PROXY: opened.proxyUrl,
          https_proxy: opened.proxyUrl,
          HTTP_PROXY: opened.proxyUrl,
          http_proxy: opened.proxyUrl,
          SSL_CERT_FILE: certificate,
          AGY_CLI_DISABLE_AUTO_UPDATE: "true",
        },
        cwd: workDirectory,
        release: () => {
          closeGate(opened);
          const removed = removeConfinedFolder(workDirectory);
          if (removed === "not-a-folder" || removed === "stuck") options.cleanupRefused?.(removed);
        },
      };
    } catch (error) {
      closeGate(gate);
      const removed = removeConfinedFolder(workDirectory);
      if (removed === "not-a-folder" || removed === "stuck") options.cleanupRefused?.(removed);
      throw error;
    }
  };
}
