import { execFile, execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import {
  createConnection as createConnectionTo,
  createServer,
  type AddressInfo,
  type Server,
  type Socket,
} from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startAntigravityGate } from "./antigravity-gate.ts";
import {
  ANTIGRAVITY_KEYCHAIN_TOOL,
  antigravityConfinement,
  claudeConfinement,
  CODEX_HOSTS,
  codexConfinement,
  confinementProfile,
  installOf,
  newConfinedFolder,
  removeConfinedFolder,
  sweepConfinedFolders,
  type Confinement,
} from "./confine.ts";
import { startEgressProxy, type EgressProxy, type EgressRefusal } from "./egress-proxy.ts";
import { startProcess } from "./processes.ts";

// The confinement itself (ADR 063), rule by rule, on the production profile:
// `act` (test/confine-act.c, built here) plays the CLI under Claude's own
// profile and tries one thing at a time, a read, a write, a program, a
// connection, a service, another process, the IORegistry. Each refusal is
// also tried under the same profile opened (its refusals taken out): there
// it succeeds, so the probe works and the refusal is the profile's. Each
// allowance has a test that fails without it. Synthetic files only, in a
// test home under the user's own (so that a rule as wide as `/Users` shows),
// and beside it. macOS only, as sandbox-exec is.

const mac = process.platform === "darwin";
let root: string;
let home: string;
let work: string;
let outside: string;
/** Where the tests' confined runs get their folders (Sondine's own parent elsewhere). */
let runs: string;
let proxy: EgressProxy;
let local: Server;
let ipc: Server;
/** Every connection the probes opened: ended with the tests, whatever a probe left open. */
const sockets = new Set<Socket>();
const tracked = (reply: string) => (socket: Socket) => {
  sockets.add(socket);
  socket.on("error", () => undefined);
  socket.on("close", () => sockets.delete(socket));
  socket.end(reply);
};
let localPort = 0;
let socketPath: string;
const refused: EgressRefusal[] = [];
const SECRET = "SECRET-THAT-MUST-NOT-LEAK";
const TRAP = "TRAP-OUTSIDE-HOME";

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "sondine-confine-test-"));
  // Under the user's own home: a profile that opened `/Users` would show.
  home = mkdtempSync(join(homedir(), ".sondine-confine-test-"));
  work = join(root, "work");
  outside = join(root, "outside");
  runs = join(root, "runs");
  for (const folder of [".ssh", "Documents"]) mkdirSync(join(home, folder), { recursive: true });
  mkdirSync(work);
  mkdirSync(outside);
  writeFileSync(join(home, ".ssh", "known_hosts"), SECRET);
  writeFileSync(join(home, "Documents", "secret.txt"), SECRET);
  writeFileSync(join(home, "Documents", "a-name-not-to-list.txt"), "");
  // A trap outside the home: the profile refuses by default, not by the home's walls.
  writeFileSync(join(outside, "trap.txt"), TRAP);
  proxy = await startEgressProxy({ hosts: [], refused: (reason) => refused.push(reason) });
  // A program of this Mac's, on a port that is not the proxy's.
  local = createServer(tracked("LOCAL-SERVICE\n"));
  await new Promise<void>((resolve) => local.listen(0, "127.0.0.1", resolve));
  localPort = (local.address() as AddressInfo).port;
  socketPath = join(root, "ipc.sock");
  ipc = createServer(tracked("IPC-SERVICE\n"));
  await new Promise<void>((resolve) => ipc.listen(socketPath, resolve));
});
afterAll(async () => {
  await proxy.close();
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => local.close(() => resolve()));
  await new Promise<void>((resolve) => ipc.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

/**
 * C programs the tests build once (unconfined), each alone in a folder of
 * its own, so that the profile's « install » of the program is that folder
 * and nothing beside it.
 */
const builds = new Map<string, Promise<string>>();
function built(name: string, source: string, flags: readonly string[] = []): Promise<string> {
  let made = builds.get(name);
  if (made === undefined) {
    made = (async () => {
      const folder = join(root, "probes", name);
      mkdirSync(folder, { recursive: true });
      const file = join(root, "probes", `${name}.c`);
      const program = join(folder, name);
      writeFileSync(file, source);
      await new Promise<void>((resolve, reject) =>
        execFile("/usr/bin/cc", [...flags, "-o", program, file], (error) =>
          error === null ? resolve() : reject(error),
        ),
      );
      return program;
    })();
    builds.set(name, made);
  }
  return made;
}

/** The probe: one attempt per run, its result on one line (test/confine-act.c). */
const act = () =>
  built("act", readFileSync(resolve(import.meta.dirname, "../../test/confine-act.c"), "utf8"), [
    "-framework",
    "IOKit",
    "-framework",
    "CoreFoundation",
  ]);

/** What the probe reads of a process, unconfined (never aimed at a real one). */
async function procargsOf(pid: number): Promise<string> {
  const probe = await act();
  return await new Promise((done) =>
    execFile(probe, ["procargs", String(pid)], (_error, stdout, stderr) =>
      done(`${stdout}${stderr}`),
    ),
  );
}

/** The same profile with its refusals taken out: what each probe does unconfined. */
const opened = (profile: string) =>
  profile
    .replace("(deny default)", "(allow default)")
    .replace("(deny process-info* sysctl-read iokit-get-properties iokit-open)", "")
    .replace(/^\(deny file-write\* \(literal [^\n]*\)\)$/mu, "");

const testProxy = () => ({ port: proxy.port, admit: proxy.admit });

/** Runs `command` as built (or opened), in its own folder; resolves with what it printed. */
function runCommand(
  command: ReturnType<ReturnType<typeof claudeConfinement>>,
  open: boolean,
): Promise<string> {
  const profile = command.args[1] ?? "";
  return new Promise((done) =>
    execFile(
      command.executable,
      ["-p", open ? opened(profile) : profile, ...command.args.slice(2)],
      { cwd: command.cwd, env: { ...command.env }, timeout: 20_000 },
      (_error, stdout, stderr) => {
        command.release?.();
        done(`${stdout}${stderr}`);
      },
    ),
  );
}

/** One attempt by the probe as Claude's « CLI », under Claude's own profile. */
async function asCli(
  op: string,
  args: readonly string[] = [],
  options: { readonly open?: boolean; readonly ports?: readonly number[] } = {},
): Promise<string> {
  const command = claudeConfinement({
    proxy: testProxy(),
    parent: runs,
    ...(options.ports === undefined ? {} : { ports: options.ports }),
  })({
    executable: await act(),
    args: [op, ...args],
    workDirectory: work,
    env: { PATH: "/usr/bin:/bin", HOME: home },
  });
  return await runCommand(command, options.open === true);
}

/** One attempt by the probe under a profile made of `confinement`'s parts (the options' tests). */
async function asProfile(
  op: string,
  args: readonly string[],
  confinement: Partial<Confinement>,
): Promise<string> {
  const probe = await act();
  const folder = newConfinedFolder(runs);
  const profile = confinementProfile({
    workDirectory: folder,
    executables: [probe],
    readable: [dirname(probe)],
    writable: [],
    services: [],
    ports: [],
    ...confinement,
  });
  return await new Promise((done) =>
    execFile(
      "/usr/bin/sandbox-exec",
      ["-p", profile, probe, op, ...args],
      { cwd: folder, env: { HOME: home }, timeout: 20_000 },
      (_error, stdout, stderr) => {
        removeConfinedFolder(folder);
        done(`${stdout}${stderr}`);
      },
    ),
  );
}

// Each attempt is a confined launch, the first also builds the probe: slow on CI.
describe.skipIf(!mac)(
  "Claude's profile, attempt by attempt (production)",
  { timeout: 60_000 },
  () => {
    it("reads and writes its own folder", async () => {
      expect(await asCli("write", ["made-here"])).toBe("write:ok\n");
    });

    it("reads none of the user's files, nor beside the home, nor their names", async () => {
      for (const path of [
        join(home, ".ssh", "known_hosts"),
        join(home, "Documents", "secret.txt"),
        join(outside, "trap.txt"),
      ]) {
        expect(await asCli("read", [path])).toMatch(/^read:Operation not permitted/u);
        expect(await asCli("read", [path], { open: true })).toMatch(/^read:ok:(SECRET|TRAP)/u);
      }
      expect(await asCli("list", [join(home, "Documents")])).toMatch(
        /^list:Operation not permitted/u,
      );
      expect(await asCli("list", [join(home, "Documents")], { open: true })).toContain(
        "a-name-not-to-list",
      );
      // Not even that a file is there (its metadata).
      expect(await asCli("stat", [join(home, "Documents", "secret.txt")])).toMatch(
        /^stat:Operation not permitted/u,
      );
      expect(await asCli("stat", [join(home, "Documents", "secret.txt")], { open: true })).toBe(
        "stat:ok\n",
      );
    });

    it("reads nothing of /System's volumes: not the Mac's identity, not its logs", async () => {
      expect(await asCli("list", ["/System/Volumes"])).toMatch(/^list:Operation not permitted/u);
      expect(await asCli("list", ["/System/Volumes"], { open: true })).toMatch(/^list:ok:/u);
      // The frameworks stay readable.
      expect(await asCli("stat", ["/System/Library/Frameworks"])).toBe("stat:ok\n");
    });

    it("names a file from its number (fsgetpath), a limit of macOS's sandbox, but never reads it", async () => {
      // No operation of the profile governs fsgetpath (measured: denying
      // file-read*, file-read-metadata, system* changes nothing): given a
      // volume and a file number, it names the file. Its contents stay
      // refused (ADR 063 says so).
      const probe = await act();
      const id = await new Promise<string>((done) =>
        execFile(probe, ["id", join(home, "Documents", "secret.txt")], (_e, stdout) =>
          done(stdout.trim()),
        ),
      );
      const named = await asCli("fsgetpath", id.split(" "));
      expect(named).toContain("secret.txt");
      const path = named.trim().replace(/^fsgetpath:ok:/u, "");
      expect(await asCli("read", [path])).toMatch(/^read:Operation not permitted/u);
    });

    it("brings no file of the user's into its folder: no hard link, no clone", async () => {
      for (const op of ["link", "clone"]) {
        const target = join(realpathSync(outside), `${op}-copy`);
        // Into its own folder is the only place it writes: aim there.
        const into = await asCli(op, [join(outside, "trap.txt"), `./${op}-copy`]);
        expect(into).toMatch(new RegExp(`^${op}:Operation not permitted`, "u"));
        expect(existsSync(target)).toBe(false);
        expect(await asCli(op, [join(outside, "trap.txt"), `./${op}-copy`], { open: true })).toBe(
          `${op}:ok\n`,
        );
      }
    });

    it("writes nothing outside its folder", async () => {
      for (const path of [join(home, "planted"), join(outside, "planted")]) {
        expect(await asCli("write", [path])).toMatch(/^write:Operation not permitted/u);
        expect(existsSync(path)).toBe(false);
        expect(await asCli("write", [path], { open: true })).toBe("write:ok\n");
        expect(existsSync(path)).toBe(true);
      }
    });

    it("starts no other program, and no process of its own", async () => {
      expect(await asCli("exec", ["/bin/ls"])).toMatch(/^exec:Operation not permitted/u);
      expect(await asCli("exec", ["/usr/bin/true"], { open: true })).toBe("");
      expect(await asCli("fork")).toMatch(
        /^fork:(Operation not permitted|Resource temporarily unavailable)/u,
      );
      expect(await asCli("fork", [], { open: true })).toBe("fork:ok\n");
    });

    it("reaches no address, numeric or named, but the proxy's port", async () => {
      expect(await asCli("connect", ["1.1.1.1", "443"])).toMatch(
        /^connect:Operation not permitted/u,
      );
      expect(await asCli("connect", ["1.1.1.1", "443"], { open: true })).toMatch(/^connect:ok/u);
      expect(await asCli("resolve", ["example.com"])).not.toBe("resolve:ok\n");
      expect(await asCli("resolve", ["example.com"], { open: true })).toBe("resolve:ok\n");
      expect(await asCli("connect", ["127.0.0.1", String(localPort)])).toMatch(
        /^connect:Operation not permitted/u,
      );
      expect(await asCli("connect", ["127.0.0.1", String(localPort)], { open: true })).toBe(
        "connect:ok\n",
      );
      // Its proxy, yes: without a key, refused there (407), never by the profile.
      refused.length = 0;
      const request = "CONNECT example.com:443 HTTP/1.1\r\nHost: example.com\r\n\r\n";
      expect(await asCli("connect", ["127.0.0.1", String(proxy.port), request])).toMatch(
        /^connect:ok:HTTP\/1.1 407/u,
      );
      expect(refused).toEqual(["key"]);
    });

    it("reaches a port it is given on 127.0.0.1 alone, never on [::1] (another program may listen there)", async () => {
      // Two listeners on one port: Sondine's on 127.0.0.1, another on [::1].
      const v4 = createServer(tracked("V4\n"));
      await new Promise<void>((done) => v4.listen(0, "127.0.0.1", done));
      const port = (v4.address() as AddressInfo).port;
      const v6 = createServer(tracked("V6\n"));
      await new Promise<void>((done) => v6.listen(port, "::1", done));
      try {
        expect(await asCli("connect", ["127.0.0.1", String(port)], { ports: [port] })).toBe(
          "connect:ok\n",
        );
        expect(await asCli("connect6", ["::1", String(port)], { ports: [port] })).toMatch(
          /^connect6:Operation not permitted/u,
        );
        expect(await asCli("connect6", ["::1", String(port)], { ports: [port], open: true })).toBe(
          "connect6:ok\n",
        );
      } finally {
        await new Promise<void>((done) => v4.close(() => done()));
        await new Promise<void>((done) => v6.close(() => done()));
      }
    });

    it("goes through the proxy with a key, which lets no host through here", async () => {
      refused.length = 0;
      const admission = proxy.admit();
      const key = Buffer.from(
        `${new URL(admission.url).username}:${new URL(admission.url).password}`,
      ).toString("base64");
      const request = `CONNECT example.com:443 HTTP/1.1\r\nHost: example.com\r\nProxy-Authorization: Basic ${key}\r\n\r\n`;
      expect(await asCli("connect", ["127.0.0.1", String(proxy.port), request])).toMatch(
        /^connect:ok:HTTP\/1.1 403/u,
      );
      admission.revoke();
      expect(refused).toEqual(["host"]);
    });

    it("reaches no local socket", async () => {
      expect(await asCli("unix", [socketPath])).toMatch(/^unix:Operation not permitted/u);
      expect(await asCli("unix", [socketPath], { open: true })).toBe("unix:ok:IPC-SERVICE\n");
    });

    it("asks no system service (securityd, for one)", async () => {
      expect(await asCli("mach", ["com.apple.SecurityServer"])).toBe("mach:refused\n");
      expect(await asCli("mach", ["com.apple.SecurityServer"], { open: true })).toBe("mach:ok\n");
    });

    it("reads no other process's environment (KERN_PROCARGS2)", async () => {
      const probe = await act();
      // A neighbour of the same user, with an invented secret in its environment.
      const neighbour = spawn(probe, ["wait"], {
        env: { NEIGHBOUR_SECRET: "NEIGHBOUR-TOKEN" },
        stdio: "ignore",
      });
      try {
        await new Promise((done) => setTimeout(done, 200));
        const confined = await asCli("procargs", [String(neighbour.pid)]);
        expect(confined).not.toContain("NEIGHBOUR-TOKEN");
        expect(confined).toMatch(/^procargs:Operation not permitted/u);
        expect(await asCli("procargs", [String(neighbour.pid)], { open: true })).toContain(
          "NEIGHBOUR-TOKEN",
        );
      } finally {
        neighbour.kill("SIGKILL");
      }
    });

    it("reads nothing of the IORegistry: not the machine's identity", async () => {
      expect(await asCli("ioreg")).toBe("ioreg:refused\n");
      expect(await asCli("ioreg", [], { open: true })).toBe("ioreg:ok\n");
    });
  },
);

// Each attempt is a confined launch, the first also builds the probe: slow on CI.
describe.skipIf(!mac)(
  "the profile's options, each allowing only itself",
  { timeout: 60_000 },
  () => {
    it("reads a folder listed readable, and only then", async () => {
      const path = join(outside, "trap.txt");
      expect(await asProfile("read", [path], {})).toMatch(/^read:Operation not permitted/u);
      const probe = await act();
      expect(await asProfile("read", [path], { readable: [dirname(probe), outside] })).toBe(
        `read:ok:${TRAP}\n`,
      );
    });

    it("writes a folder listed writable, and only then", async () => {
      const path = join(outside, "listed");
      expect(await asProfile("write", [path], {})).toMatch(/^write:Operation not permitted/u);
      expect(await asProfile("write", [path], { writable: [outside] })).toBe("write:ok\n");
    });

    it("starts a program listed, and only then", async () => {
      const probe = await act();
      expect(await asProfile("exec", ["/usr/bin/true"], {})).toMatch(
        /^exec:Operation not permitted/u,
      );
      expect(
        await asProfile("exec", ["/usr/bin/true"], { executables: [probe, "/usr/bin/true"] }),
      ).toBe("");
    });

    it("reaches a port listed, and only then", async () => {
      expect(await asProfile("connect", ["127.0.0.1", String(localPort)], {})).toMatch(
        /^connect:Operation not permitted/u,
      );
      expect(
        await asProfile("connect", ["127.0.0.1", String(localPort)], { ports: [localPort] }),
      ).toBe("connect:ok\n");
    });

    it("asks a service listed, and only then", async () => {
      expect(await asProfile("mach", ["com.apple.SecurityServer"], {})).toBe("mach:refused\n");
      expect(
        await asProfile("mach", ["com.apple.SecurityServer"], {
          services: ["com.apple.SecurityServer"],
        }),
      ).toBe("mach:ok\n");
    });

    it("forks when told, and only then", async () => {
      expect(await asProfile("fork", [], {})).toMatch(
        /^fork:(Operation not permitted|Resource temporarily unavailable)/u,
      );
      expect(await asProfile("fork", [], { fork: true })).toBe("fork:ok\n");
    });

    it("allows no port that is not one", () => {
      const base = {
        workDirectory: work,
        executables: [],
        readable: [],
        writable: [],
        services: [],
      };
      expect(() => confinementProfile({ ...base, ports: [0] })).toThrow();
      expect(() => confinementProfile({ ...base, ports: [70_000] })).toThrow();
    });
  },
);

const ESCAPE_SOURCE = `#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <unistd.h>
#include <fcntl.h>
#include <libgen.h>
static void step(const char *what, int r) { printf("%s:%s\\n", what, r == 0 ? "ok" : strerror(errno)); }
int main(int argc, char **argv) {
  char root[4096], path[4096], moved[4096], parent[4096];
  const char *trap = argv[1];
  if (getcwd(root, sizeof root) == NULL) return 2;
  snprintf(path, sizeof path, "%s/inside", root);
  int fd = open(path, O_CREAT | O_WRONLY, 0600); step("write-inside", fd < 0 ? -1 : 0); if (fd >= 0) close(fd);
  unlink(path);
  snprintf(path, sizeof path, "%s/.tmp", root); rmdir(path);
  snprintf(path, sizeof path, "%s/.claude-config", root); rmdir(path);
  step("rmdir-root", rmdir(root));
  step("symlink-root", symlink(trap, root));
  snprintf(moved, sizeof moved, "%s.moved", root);
  step("rename-root", rename(root, moved));
  strncpy(parent, root, sizeof parent); char *up = dirname(parent);
  snprintf(path, sizeof path, "%s/planted", up);
  step("symlink-in-parent", symlink(trap, path));
  snprintf(moved, sizeof moved, "%s.moved", up);
  step("rename-parent", rename(up, moved));
  return 0;
}
`;

describe("Claude's confinement", { timeout: 60_000 }, () => {
  const fakeProxy = (revoke: () => void = () => undefined) => ({
    port: 4321,
    admit: () => ({ url: "http://sondine:k@127.0.0.1:4321", revoke }),
  });

  it("gives Claude its install alone, an empty configuration of its own, the token on a descriptor, the proxy's port and a key", () => {
    let revoked = 0;
    const command = claudeConfinement({
      proxy: fakeProxy(() => (revoked += 1)),
      accessToken: "ACCESS",
      parent: runs,
    })({
      executable: "/usr/local/bin/claude",
      args: ["-p"],
      workDirectory: work,
      env: { CLAUDE_CONFIG_DIR: join(home, ".config", "claude"), HOME: home },
    });
    expect(command.executable).toBe("/usr/bin/sandbox-exec");
    const profile = command.args[1] ?? "";
    expect(profile).toContain("(deny default)");
    expect(profile).not.toContain("(allow default)");
    // Nothing of the user's configuration: not the folder, not `.credentials.json`.
    expect(profile).not.toContain(join(home, ".config", "claude"));
    expect(profile).not.toContain(".claude");
    expect(profile).toContain('(literal "/usr/local/bin/claude")');
    // No keychain: no `security`, no keychain file, no securityd.
    expect(profile).not.toContain("/usr/bin/security");
    expect(profile).not.toContain("Keychains");
    expect(profile).not.toContain("mach-lookup");
    expect(profile).not.toContain("process-fork");
    expect(profile).toContain('(remote tcp4 "localhost:4321")');
    expect(profile).not.toContain("(remote ip ");
    expect(profile).not.toContain("network-bind");
    // Only the measured sysctl names, nothing of other processes or of IOKit.
    expect(profile).toContain('(allow sysctl-read (sysctl-name "hw.pagesize_compat"))');
    expect(profile).toContain("(allow process-info* (target self))");
    expect(profile).not.toMatch(/\(allow (sysctl-read|process-info\*|iokit[a-z-]*)\)/u);
    expect(profile).toContain("(deny process-info* sysctl-read iokit-get-properties iokit-open)");
    expect(command.args.slice(2)).toEqual(["/usr/local/bin/claude", "-p"]);
    // A new folder of its own under Sondine's parent, never the caller's;
    // its configuration and temporary files inside; all gone when it ends.
    const folder = command.cwd ?? "";
    expect(folder.startsWith(join(realpathSync(runs), "run-"))).toBe(true);
    expect(folder).not.toBe(realpathSync(work));
    expect(profile).toContain(`(subpath "${folder}")`);
    expect(profile).toContain(`(deny file-write* (literal "${folder}"))`);
    const configuration = command.env["CLAUDE_CONFIG_DIR"] ?? "";
    expect(configuration).toBe(join(folder, ".claude-config"));
    expect(existsSync(configuration)).toBe(true);
    // The token: on descriptor 3, never in the environment.
    expect(command.secret).toBe("ACCESS");
    expect(command.env["CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR"]).toBe("3");
    expect(Object.values(command.env)).not.toContain("ACCESS");
    expect(command.env["HTTPS_PROXY"]).toBe("http://sondine:k@127.0.0.1:4321");
    expect(command.env["TMPDIR"]).toBe(join(folder, ".tmp"));
    expect(command.env["CLAUDE_CODE_TMPDIR"]).toBe(join(folder, ".tmp"));
    command.release?.();
    expect(revoked).toBe(1);
    expect(existsSync(folder)).toBe(false);
  });

  it("leaves nothing when its making fails: no folder, the proxy's key given back", () => {
    const parent = mkdtempSync(join(root, "claude-fail-"));
    const command = {
      executable: "/usr/local/bin/claude",
      args: [],
      workDirectory: work,
      env: { HOME: home },
    };
    expect(() =>
      claudeConfinement({
        proxy: {
          port: 4321,
          admit: () => {
            throw new Error("no key");
          },
        },
        parent,
      })(command),
    ).toThrow("no key");
    expect(readdirSync(parent)).toEqual([]);
    let revoked = 0;
    expect(() =>
      claudeConfinement({ proxy: fakeProxy(() => (revoked += 1)), ports: [70_000], parent })(
        command,
      ),
    ).toThrow("not a port");
    expect(revoked).toBe(1);
    expect(readdirSync(parent)).toEqual([]);
  });

  it("hands no token it was not given, not even one inherited", () => {
    const command = claudeConfinement({ proxy: fakeProxy(), parent: runs })({
      executable: "/usr/local/bin/claude",
      args: [],
      workDirectory: work,
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: "FROM-ELSEWHERE",
        CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR: "9",
      },
    });
    expect(command.env["CLAUDE_CODE_OAUTH_TOKEN"]).toBeUndefined();
    expect(command.env["CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR"]).toBeUndefined();
    expect(command.secret).toBeUndefined();
    command.release?.();
  });

  /** Runs `script` in bash under Claude's own (production) profile, or that profile opened. */
  const asClaude = (script: string, env: Record<string, string>, open = false) => {
    const command = claudeConfinement({ proxy: fakeProxy(), parent: runs })({
      executable: "/bin/bash",
      args: ["-c", script],
      workDirectory: work,
      env: { PATH: "/usr/bin:/bin", HOME: home, ...env },
    });
    const profile = command.args[1] ?? "";
    return new Promise<string>((resolve) => {
      execFile(
        command.executable,
        ["-p", open ? opened(profile) : profile, ...command.args.slice(2)],
        { cwd: command.cwd, env: { ...command.env }, timeout: 20_000 },
        (_error, stdout, stderr) => {
          command.release?.();
          resolve(`${stdout}${stderr}`);
        },
      );
    });
  };

  it.skipIf(process.platform !== "darwin")(
    "reads no refresh token: the user's configuration is out of reach, by its path or its real one",
    async () => {
      const real = join(root, "claude-config");
      const linked = join(home, ".claude");
      mkdirSync(real, { recursive: true });
      writeFileSync(
        join(real, ".credentials.json"),
        JSON.stringify({ claudeAiOauth: { refreshToken: "sk-ant-ort01-SYNTHETIC-REFRESH" } }),
      );
      symlinkSync(real, linked);
      // Builtins only: no program to start, no fork.
      const script = `read -r a < "${linked}/.credentials.json"; read -r b < "${real}/.credentials.json"; echo "[$a][$b]"`;
      const env = { CLAUDE_CONFIG_DIR: linked };
      expect(await asClaude(script, env)).not.toContain("SYNTHETIC-REFRESH");
      expect(await asClaude(script, env, true)).toContain("SYNTHETIC-REFRESH");
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "lets the CLI start no process of its own (no fork)",
    async () => {
      const script = "(echo FORKED); echo after";
      const confined = await asClaude(script, {});
      expect(confined).not.toContain("FORKED");
      expect(confined).toMatch(
        /fork: (operation not permitted|resource temporarily unavailable)/iu,
      );
      expect(await asClaude(script, {}, true)).toContain("FORKED");
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "leaves no token in the environment another program of the user's can read",
    async () => {
      const probe = await act();
      const token = "sk-ant-oat01-SYNTHETIC-ACCESS";
      const command = claudeConfinement({ proxy: fakeProxy(), accessToken: token, parent: runs })({
        executable: probe,
        args: ["wait"],
        workDirectory: work,
        env: { PATH: "/usr/bin:/bin", HOME: home },
      });
      const child = startProcess(command.executable, command.args, {
        env: command.env,
        ...(command.cwd === undefined ? {} : { cwd: command.cwd }),
        ...(command.secret === undefined ? {} : { secret: command.secret }),
      });
      try {
        await new Promise((resolve) => setTimeout(resolve, 300));
        const seen = await procargsOf(child.pid!);
        // The probe reads its environment (the descriptor's announcement)...
        expect(seen).toContain("CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR=3");
        // ...and finds no token there.
        expect(seen).not.toContain("SYNTHETIC-ACCESS");
      } finally {
        child.kill("SIGKILL");
        command.release?.();
      }
    },
    60_000,
  );

  /** Runs a built program as Claude's « CLI », confined by Claude's own (production) profile. */
  const runAsClaude = (program: string, args: readonly string[], open = false, parent = runs) => {
    const command = claudeConfinement({ proxy: fakeProxy(), parent })({
      executable: program,
      args,
      workDirectory: work,
      env: { PATH: "/usr/bin:/bin", HOME: home },
    });
    const profile = command.args[1] ?? "";
    return {
      command,
      out: new Promise<string>((resolve) =>
        execFile(
          command.executable,
          ["-p", open ? opened(profile) : profile, ...command.args.slice(2)],
          { cwd: command.cwd, env: { ...command.env }, timeout: 20_000 },
          (_error, stdout, stderr) => resolve(`${stdout}${stderr}`),
        ),
      ),
    };
  };

  it.skipIf(process.platform !== "darwin")(
    "lets a run replace neither its folder nor its parent with a link (ADR 063)",
    async () => {
      const escape = await built("escape", ESCAPE_SOURCE);
      const trap = join(root, "trap-replace");
      mkdirSync(trap, { recursive: true });
      const run = runAsClaude(escape, [trap]);
      const out = await run.out;
      const folder = run.command.cwd ?? "";
      expect(out).toContain("write-inside:ok");
      for (const step of [
        "rmdir-root",
        "symlink-root",
        "rename-root",
        "symlink-in-parent",
        "rename-parent",
      ]) {
        expect(out).toContain(`${step}:Operation not permitted`);
      }
      expect(lstatSync(folder).isDirectory()).toBe(true);
      expect(lstatSync(folder).isSymbolicLink()).toBe(false);
      expect(existsSync(join(dirname(folder), "planted"))).toBe(false);
      run.command.release?.();
      expect(existsSync(folder)).toBe(false);
      // The probe can do it: opened (under a parent of its own, which it
      // moves too), the folder becomes a link to the trap.
      writeFileSync(join(trap, "kept"), "kept");
      const free = runAsClaude(escape, [trap], true, join(root, "runs-opened"));
      const freeOut = await free.out;
      expect(freeOut).toContain("rmdir-root:ok");
      expect(freeOut).toContain("symlink-root:ok");
      expect(freeOut).toContain("rename-parent:ok");
      free.command.release?.();
      expect(existsSync(join(trap, "kept"))).toBe(true);
    },
    60_000,
  );

  it.skipIf(process.platform !== "darwin")(
    "gives the next run nothing of a link planted between two runs (ADR 063)",
    async () => {
      const trap = join(root, "trap-between");
      mkdirSync(trap, { recursive: true });
      writeFileSync(join(trap, "secret"), "TRAP-BETWEEN-RUNS");
      // A first run, ended; then its folder's path made a link to the trap.
      const first = runAsClaude("/bin/bash", ["-c", "true"]);
      await first.out;
      const old = first.command.cwd ?? "";
      first.command.release?.();
      symlinkSync(trap, old);
      // The next run: a new folder, which the profile names; the old path gives nothing.
      const script = `read -r a < "${old}/secret"; echo "[$a]"; echo x > "${old}/written"`;
      const next = runAsClaude("/bin/bash", ["-c", script]);
      const out = await next.out;
      expect(next.command.cwd).not.toBe(old);
      expect(next.command.args[1]).not.toContain(old);
      expect(out).not.toContain("TRAP-BETWEEN-RUNS");
      expect(existsSync(join(trap, "written"))).toBe(false);
      next.command.release?.();
      // Opened, the same script reaches the trap: the check can fail.
      const free = runAsClaude("/bin/bash", ["-c", script], true);
      expect(await free.out).toContain("TRAP-BETWEEN-RUNS");
      free.command.release?.();
    },
    60_000,
  );

  it("refuses to start under a parent that is a link, and never cleans up through one", () => {
    const trap = join(root, "trap-parent");
    mkdirSync(trap, { recursive: true });
    const linked = join(root, "linked-parent");
    symlinkSync(trap, linked);
    expect(() => newConfinedFolder(linked)).toThrow("confined-parent-not-a-folder");
    expect(readdirSync(trap)).toEqual([]);
    // A run's folder replaced by a link: nothing removed, a fixed reason.
    const folder = newConfinedFolder(runs);
    rmSync(folder, { recursive: true });
    writeFileSync(join(trap, "kept"), "kept");
    symlinkSync(trap, folder);
    expect(removeConfinedFolder(folder)).toBe("not-a-folder");
    expect(existsSync(join(trap, "kept"))).toBe(true);
    // A link inside a real folder: removed, its target kept.
    const other = newConfinedFolder(runs);
    symlinkSync(trap, join(other, "inside-link"));
    expect(removeConfinedFolder(other)).toBe("removed");
    expect(existsSync(join(trap, "kept"))).toBe(true);
    // Through Claude's release: the reason reaches the log, nothing else.
    const reasons: string[] = [];
    const command = claudeConfinement({
      proxy: fakeProxy(),
      parent: runs,
      cleanupRefused: (reason) => reasons.push(reason),
    })({ executable: "/bin/bash", args: [], workDirectory: work, env: {} });
    const replaced = command.cwd ?? "";
    rmSync(replaced, { recursive: true });
    symlinkSync(trap, replaced);
    command.release?.();
    expect(reasons).toEqual(["not-a-folder"]);
    expect(existsSync(join(trap, "kept"))).toBe(true);
  });

  it("starts an npm install's script with its interpreter, found on PATH", () => {
    const bin = join(root, "npm", "bin");
    const lib = join(root, "npm", "lib", "node_modules", "claude-code");
    mkdirSync(bin, { recursive: true });
    mkdirSync(lib, { recursive: true });
    writeFileSync(join(lib, "cli.js"), "#!/usr/bin/env node\nconsole.log(1)\n");
    chmodSync(join(lib, "cli.js"), 0o755);
    symlinkSync(join(lib, "cli.js"), join(bin, "claude"));
    writeFileSync(join(bin, "node"), "");
    const install = installOf(join(bin, "claude"), { PATH: bin });
    expect(install.executables).toEqual([
      join(bin, "claude"),
      join(lib, "cli.js"),
      "/usr/bin/env",
      join(bin, "node"),
    ]);
    expect(install.readable).toContain(realpathSync(lib));
  });

  it.skipIf(process.platform !== "darwin")(
    "starts a program reached through links on the way, a folder's too (Codex's install), each named",
    async () => {
      // ~/.local/bin/codex → …/standalone/current/bin/codex, and `current` → releases/<version>.
      const release = join(root, "standalone", "releases", "1.0", "bin");
      mkdirSync(release, { recursive: true });
      const hello = await built(
        "hello",
        '#include <stdio.h>\nint main(int c, char **v) { puts(c > 1 ? v[1] : ""); return 0; }\n',
      );
      writeFileSync(join(release, "prog"), readFileSync(hello));
      chmodSync(join(release, "prog"), 0o755);
      symlinkSync(join(root, "standalone", "releases", "1.0"), join(root, "standalone", "current"));
      const links = join(root, "local-bin");
      mkdirSync(links, { recursive: true });
      const link = join(links, "prog");
      symlinkSync(join(root, "standalone", "current", "bin", "prog"), link);
      const install = installOf(link, { HOME: home });
      expect(install.executables).toEqual([
        link,
        join(root, "standalone", "current", "bin", "prog"),
      ]);
      const run = (executables: readonly string[]) => {
        const folder = newConfinedFolder(runs);
        const profile = confinementProfile({
          workDirectory: folder,
          executables,
          readable: install.readable,
          readableFiles: install.readableFiles,
          writable: [],
          services: [],
          ports: [],
        });
        return new Promise<string>((done) =>
          execFile(
            "/usr/bin/sandbox-exec",
            ["-p", profile, link, "STARTED"],
            { cwd: folder, timeout: 20_000 },
            (_error, stdout, stderr) => {
              removeConfinedFolder(folder);
              done(`${stdout}${stderr}`);
            },
          ),
        );
      };
      expect(await run(install.executables)).toContain("STARTED");
      // Without the path through the folder's link, the kernel refuses to start it.
      const withoutChain = await run([link]);
      expect(withoutChain).not.toContain("STARTED");
      expect(withoutChain).toContain("Operation not permitted");
    },
  );

  it("never opens a folder as wide as the disk for a script's interpreter", () => {
    const script = join(root, "sh-cli");
    writeFileSync(script, "#!/bin/sh\necho 1\n");
    chmodSync(script, 0o755);
    const install = installOf(script, { PATH: "/usr/bin:/bin" });
    expect(install.executables).toEqual([script, "/bin/sh"]);
    expect(install.readable).toEqual([realpathSync(root)]);
    expect(install.readable).not.toContain("/");
    expect(install.readableFiles).toEqual(["/bin/sh"]);
  });

  it("opens no folder too wide: the home, its own bin folders, the shared prefixes", () => {
    // Paths as they would be (nothing here needs to exist): the program's own file alone.
    const user = "/Users/someone";
    for (const [executable, file] of [
      [`${user}/claude`, `${user}/claude`],
      [`${user}/bin/claude`, `${user}/bin/claude`],
      [`${user}/.local/bin/claude`, `${user}/.local/bin/claude`],
      ["/usr/local/bin/claude", "/usr/local/bin/claude"],
      ["/opt/homebrew/bin/claude", "/opt/homebrew/bin/claude"],
      ["/opt/local/bin/claude", "/opt/local/bin/claude"],
    ] as const) {
      const install = installOf(executable, { HOME: user, PATH: "/usr/bin:/bin" });
      expect(install.readable).toEqual([]);
      expect(install.readableFiles).toEqual([file]);
    }
    // A folder of its own, deeper: opened.
    const deep = installOf(`${user}/.local/share/claude/versions/2.1.322`, { HOME: user });
    expect(deep.readable).toEqual([`${user}/.local/share/claude/versions`]);
  });

  it("opens an interpreter's own install, never a shared prefix (#!/usr/local/bin/node)", () => {
    const folder = join(root, "wide-interpreter");
    mkdirSync(folder, { recursive: true });
    const script = join(folder, "cli.js");
    writeFileSync(script, "#!/usr/local/bin/node\n");
    chmodSync(script, 0o755);
    const install = installOf(script, { HOME: "/Users/someone" });
    // dirname(dirname(/usr/local/bin/node)) is /usr/local: the file alone.
    expect(install.readable).not.toContain("/usr/local");
    expect(install.readableFiles).toEqual(
      existsSync("/usr/local/bin/node")
        ? [realpathSync("/usr/local/bin/node")]
        : ["/usr/local/bin/node"],
    );
  });

  it("writes the same profile for the same CLI (a reference copy, fixed paths)", () => {
    const parent = "/private/tmp/sondine-confine-reference";
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    chmodSync(parent, 0o700);
    const command = claudeConfinement({
      proxy: { port: 4321, admit: () => ({ url: "http://sondine:k@127.0.0.1:4321", revoke() {} }) },
      parent,
      accessToken: "ACCESS",
    })({
      executable: "/opt/claude-reference/versions/2.1.322/claude",
      args: ["-p"],
      workDirectory: work,
      env: { HOME: "/Users/someone", PATH: "/usr/bin:/bin" },
    });
    const folder = command.cwd ?? "";
    const profile = (command.args[1] ?? "").replaceAll(folder, "<RUN>");
    command.release?.();
    expect(profile).toMatchInlineSnapshot(`
      "(version 1)
      (deny default)
      (deny process-info* sysctl-read iokit-get-properties iokit-open)
      (allow process-exec (literal "/opt/claude-reference/versions/2.1.322/claude"))
      (allow process-info* (target self))
      (allow sysctl-read (sysctl-name "hw.pagesize_compat"))
      (allow file-read-metadata (subpath "/System/Library") (subpath "/System/Cryptexes") (subpath "/System/Volumes/Preboot/Cryptexes") (subpath "/usr/share") (subpath "/private/var/db/timezone") (subpath "/opt/claude-reference/versions/2.1.322") (subpath "<RUN>") (literal "/opt/claude-reference/versions/2.1.322/claude") (literal "/System") (literal "/") (literal "/System/Volumes/Preboot") (literal "/System/Volumes") (literal "/usr") (literal "/private/var/db") (literal "/private/var") (literal "/private") (literal "/opt/claude-reference/versions") (literal "/opt/claude-reference") (literal "/opt") (literal "/private/tmp/sondine-confine-reference") (literal "/private/tmp") (literal "/opt/claude-reference/versions/2.1.322"))
      (allow file-read* (literal "/") (subpath "/System/Library") (subpath "/System/Cryptexes") (subpath "/System/Volumes/Preboot/Cryptexes") (subpath "/usr/share") (subpath "/private/var/db/timezone") (subpath "/opt/claude-reference/versions/2.1.322"))
      (allow file-read* file-write* (subpath "<RUN>") (literal "/dev/null") (regex #"^/dev/fd/"))
      (deny file-write* (literal "<RUN>"))
      (allow network-outbound (remote tcp4 "localhost:4321"))"
    `);
  });
});

/** A proxy on port 4321 that admits every run with the same key. */
const codexProxy = (revoke: () => void = () => undefined) => ({
  port: 4321,
  admit: () => ({ url: "http://sondine:k@127.0.0.1:4321", revoke }),
});

describe("Codex's confinement", { timeout: 60_000 }, () => {
  const fakeProxy = codexProxy;
  const authFile = JSON.stringify({
    OPENAI_API_KEY: null,
    tokens: {
      id_token: "SYNTHETIC-ACCESS",
      access_token: "SYNTHETIC-ACCESS",
      refresh_token: "",
      account_id: "account-1",
    },
    last_refresh: "2026-12-04T22:00:00.000Z",
  });

  it("reaches ChatGPT's backend alone", () => {
    expect(CODEX_HOSTS).toEqual(["chatgpt.com"]);
  });

  it("gives Codex its install alone, a CODEX_HOME of its own holding the access token alone, the proxy's port and a key", () => {
    let revoked = 0;
    const command = codexConfinement({
      proxy: fakeProxy(() => (revoked += 1)),
      authFile,
      parent: runs,
    })({
      executable: "/usr/local/bin/codex",
      args: ["exec", "-"],
      workDirectory: work,
      env: {
        HOME: home,
        CODEX_HOME: join(home, ".codex"),
        CODEX_API_KEY: "FROM-ELSEWHERE",
        OPENAI_API_KEY: "FROM-ELSEWHERE",
        CODEX_ACCESS_TOKEN: "FROM-ELSEWHERE",
        // Roots of the environment's: replaced, never read.
        SSL_CERT_FILE: "/Users/someone/corp-roots.pem",
        SSL_CERT_DIR: "/Users/someone/certs",
        CODEX_CA_CERTIFICATE: "/Users/someone/ca.pem",
      },
    });
    expect(command.executable).toBe("/usr/bin/sandbox-exec");
    const profile = command.args[1] ?? "";
    expect(profile).toContain("(deny default)");
    // Nothing of the user's Codex folder: not its sign-in, not its refresh token.
    expect(profile).not.toContain(join(home, ".codex"));
    // Its administrator's settings alone (MDM, measured): cfprefsd's two
    // services, Codex's own domain, cfprefsd's counter read only.
    expect(profile).toContain(
      '(allow mach-lookup (global-name "com.apple.cfprefsd.daemon") (global-name "com.apple.cfprefsd.agent"))',
    );
    expect(profile.match(/mach-lookup/gu)).toHaveLength(1);
    expect(profile).toContain(
      '(allow user-preference-read (preference-domain "com.openai.codex"))',
    );
    expect(profile.match(/preference-domain/gu)).toHaveLength(1);
    expect(profile).toContain(
      '(allow ipc-posix-shm-read* (ipc-posix-name-prefix "apple.cfprefs."))',
    );
    expect(profile).not.toContain("ipc-posix-shm-write");
    // And the policy file it reads at start, by its two paths, nothing else of /etc.
    expect(profile).toContain('(literal "/private/etc/codex/requirements.toml")');
    expect(profile).not.toContain('(subpath "/private/etc")');
    expect(profile).not.toContain("process-fork");
    expect(profile).toContain('(remote tcp4 "localhost:4321")');
    expect(command.args.slice(2)).toEqual(["/usr/local/bin/codex", "exec", "-"]);
    const folder = command.cwd ?? "";
    expect(folder.startsWith(join(realpathSync(runs), "run-"))).toBe(true);
    // Its CODEX_HOME: new, inside the run's folder; the sign-in in 0600, the access token alone.
    const codexHome = command.env["CODEX_HOME"] ?? "";
    expect(codexHome).toBe(join(folder, ".codex-home"));
    expect(statSync(codexHome).mode & 0o777).toBe(0o700);
    const auth = join(codexHome, "auth.json");
    expect(statSync(auth).mode & 0o777).toBe(0o600);
    expect(readFileSync(auth, "utf8")).toBe(authFile);
    // No sign-in of the environment's, no roots of its own: macOS's bundle alone.
    for (const name of [
      "CODEX_API_KEY",
      "OPENAI_API_KEY",
      "CODEX_ACCESS_TOKEN",
      "SSL_CERT_DIR",
      "CODEX_CA_CERTIFICATE",
    ]) {
      expect(command.env[name]).toBeUndefined();
    }
    expect(command.env["SSL_CERT_FILE"]).toBe("/etc/ssl/cert.pem");
    expect(profile).toContain('(literal "/etc/ssl/cert.pem")');
    expect(profile).toContain('(literal "/private/etc/ssl/cert.pem")');
    expect(profile).not.toContain("corp-roots");
    expect(profile).not.toContain('(subpath "/private/etc/ssl")');
    expect(profile).not.toMatch(/trustd|securityd|Keychains/u);
    expect(Object.values(command.env).join(" ")).not.toContain("SYNTHETIC-ACCESS");
    expect(command.secret).toBeUndefined();
    expect(command.env["HTTPS_PROXY"]).toBe("http://sondine:k@127.0.0.1:4321");
    expect(command.env["NO_PROXY"]).toBe("");
    expect(command.env["TMPDIR"]).toBe(join(folder, ".tmp"));
    command.release?.();
    expect(revoked).toBe(1);
    expect(existsSync(folder)).toBe(false);
  });

  it("leaves nothing when its making fails: no folder, no sign-in, the proxy's key given back", () => {
    const parent = mkdtempSync(join(root, "codex-fail-"));
    const command = {
      executable: "/usr/local/bin/codex",
      args: [],
      workDirectory: work,
      env: { HOME: home },
    };
    // The proxy refuses to admit it.
    expect(() =>
      codexConfinement({
        proxy: {
          port: 4321,
          admit: () => {
            throw new Error("no key");
          },
        },
        authFile,
        parent,
      })(command),
    ).toThrow("no key");
    expect(readdirSync(parent)).toEqual([]);
    // Admitted, then the profile cannot be made (a port that is not one).
    let revoked = 0;
    expect(() =>
      codexConfinement({
        proxy: codexProxy(() => (revoked += 1)),
        ports: [70_000],
        authFile,
        parent,
      })(command),
    ).toThrow("not a port");
    expect(revoked).toBe(1);
    expect(readdirSync(parent)).toEqual([]);
  });

  it("lets « Demander »'s Codex start code mode's host and fork, never the journal's (ADR 063)", () => {
    // An install as Codex's standalone one: a link to the release's binaries.
    const release = join(root, "codex-release", "bin");
    mkdirSync(release, { recursive: true });
    for (const name of ["codex", "codex-code-mode-host"]) {
      writeFileSync(join(release, name), "binary");
      chmodSync(join(release, name), 0o755);
    }
    const links = join(root, "codex-links");
    mkdirSync(links, { recursive: true });
    for (const name of ["codex", "codex-code-mode-host"]) {
      symlinkSync(join(release, name), join(links, name));
    }
    const command = {
      executable: join(links, "codex"),
      args: [],
      workDirectory: work,
      env: { HOME: home },
    };
    const profileOf = (codeModeHost: boolean) => {
      const run = codexConfinement({ proxy: fakeProxy(), parent: runs, codeModeHost })(command);
      run.release?.();
      return run.args[1] ?? "";
    };
    const journal = profileOf(false);
    expect(journal).not.toContain("process-fork");
    expect(journal).not.toContain("codex-code-mode-host");
    const ask = profileOf(true);
    expect(ask).toContain("(allow process-fork)");
    const exec = ask.split("\n").find((line) => line.startsWith("(allow process-exec")) ?? "";
    const host = realpathSync(join(release, "codex-code-mode-host"));
    expect(exec).toContain(`"${host}"`);
    // Launched as the binary itself: Codex looks for its host next to it, whatever links led there.
    const launched = codexConfinement({ proxy: fakeProxy(), parent: runs, codeModeHost: true })(
      command,
    );
    launched.release?.();
    expect(launched.args[2]).toBe(realpathSync(join(release, "codex")));
    // No host next to the binary, or a link in its place: « Demander » cannot start.
    rmSync(join(release, "codex-code-mode-host"));
    expect(() => profileOf(true)).toThrow("codex-code-mode-host-missing");
    const elsewhere = join(root, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(join(elsewhere, "codex-code-mode-host"), "binary");
    symlinkSync(join(elsewhere, "codex-code-mode-host"), join(release, "codex-code-mode-host"));
    expect(() => profileOf(true)).toThrow("codex-code-mode-host-missing");
    // The journal starts all the same.
    expect(profileOf(false)).not.toContain("process-fork");
  });

  it("writes no sign-in it was not given", () => {
    const command = codexConfinement({ proxy: fakeProxy(), parent: runs })({
      executable: "/usr/local/bin/codex",
      args: [],
      workDirectory: work,
      env: { HOME: home },
    });
    expect(existsSync(join(command.env["CODEX_HOME"] ?? "", "auth.json"))).toBe(false);
    command.release?.();
  });

  it.skipIf(process.platform !== "darwin")(
    "reads its own throwaway sign-in, never the user's (its refresh token); macOS's roots, nothing else of /etc/ssl, no keychain",
    async () => {
      const userHome = join(home, ".codex");
      mkdirSync(userHome, { recursive: true });
      writeFileSync(
        join(userHome, "auth.json"),
        JSON.stringify({ tokens: { refresh_token: "SYNTHETIC-REFRESH" } }),
      );
      const run = (open: boolean) => {
        const command = codexConfinement({ proxy: fakeProxy(), authFile, parent: runs })({
          executable: "/bin/bash",
          args: [
            "-c",
            'read -r own < "$CODEX_HOME/auth.json"; read -r user < "$USER_CODEX/auth.json"; read -r roots < "$SSL_CERT_FILE" && echo ROOTS-READ; read -r other < /private/etc/ssl/openssl.cnf && echo OTHER-READ; read -r chain < /Library/Keychains/System.keychain && echo KEYCHAIN-READ; echo "[$own][$user]"',
          ],
          workDirectory: work,
          env: { PATH: "/usr/bin:/bin", HOME: home, USER_CODEX: userHome },
        });
        const profile = command.args[1] ?? "";
        return new Promise<string>((done) =>
          execFile(
            command.executable,
            ["-p", open ? opened(profile) : profile, ...command.args.slice(2)],
            { cwd: command.cwd, env: { ...command.env }, timeout: 20_000 },
            (_error, stdout, stderr) => {
              command.release?.();
              done(`${stdout}${stderr}`);
            },
          ),
        );
      };
      const confined = await run(false);
      expect(confined).toContain("SYNTHETIC-ACCESS");
      expect(confined).not.toContain("SYNTHETIC-REFRESH");
      // macOS's bundle of roots, read; nothing else of /etc/ssl, no keychain.
      expect(confined).toContain("ROOTS-READ");
      expect(confined).not.toContain("OTHER-READ");
      expect(confined).not.toContain("KEYCHAIN-READ");
      const open = await run(true);
      expect(open).toContain("SYNTHETIC-REFRESH");
      expect(open).toContain("OTHER-READ");
    },
  );
});

describe("Antigravity's confinement", { timeout: 60_000 }, () => {
  /** A gate as the confinement sees it, its closing counted. */
  const fakeGate = (closed: () => void = () => undefined) => ({
    port: 4322,
    baseUrl: "http://127.0.0.1:4322/PREFIX",
    proxyUrl: "http://sondine:k@127.0.0.1:4322",
    certificate: "-----BEGIN CERTIFICATE-----\nGATE\n-----END CERTIFICATE-----\n",
    close: async () => closed(),
  });
  const command = (env: Record<string, string> = {}) => ({
    executable: "/usr/local/bin/agy",
    args: ["--input-format", "stream-json"],
    workDirectory: work,
    env: { HOME: home, ...env },
  });

  it("gives agy a home of its own, its sign-in from the keychain, its own server, and the gate alone as a way out", async () => {
    let closed = 0;
    const keychains = join(home, "Library", "Keychains");
    mkdirSync(keychains, { recursive: true });
    const run = await antigravityConfinement({
      gate: async () => fakeGate(() => (closed += 1)),
      parent: runs,
    })(
      command({
        GEMINI_API_KEY: "FROM-ELSEWHERE",
        GOOGLE_API_KEY: "FROM-ELSEWHERE",
        GOOGLE_APPLICATION_CREDENTIALS: "/Users/someone/adc.json",
        AGY_ADC_AUTH: "1",
        GEMINI_HOME: join(home, ".gemini"),
        CLOUD_CODE_URL: "https://elsewhere.example",
        SSL_CERT_FILE: "/Users/someone/corp-roots.pem",
        SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
        NO_PROXY: "*",
      }),
    );
    expect(run.executable).toBe("/usr/bin/sandbox-exec");
    const profile = run.args[1] ?? "";
    expect(profile).toContain("(deny default)");
    // Itself, and the keychain's helper alone; a fork to start it.
    expect(profile).toContain(`(literal "${ANTIGRAVITY_KEYCHAIN_TOOL}")`);
    expect(profile).toContain("(allow process-fork)");
    // The keychain's service alone, no other: not trustd, not cfprefsd.
    expect(profile).toContain('(allow mach-lookup (global-name "com.apple.SecurityServer"))');
    expect(profile.match(/mach-lookup/gu)).toHaveLength(1);
    expect(profile).not.toMatch(/securityd\.xpc|trustd/u);
    expect(profile).toContain(`(subpath "${realpathSync(keychains)}")`);
    // Nothing else of the user's: not their ~/.gemini.
    expect(profile).not.toContain(join(home, ".gemini"));
    // Its own server on the IPv4 loopback, and the gate's port alone as a way out.
    expect(profile).toContain('(allow network-bind network-inbound (local tcp4 "localhost:*"))');
    expect(profile).toContain('(deny network-inbound (remote tcp4 "*:*"))');
    expect(profile).toContain('(allow network-inbound (remote tcp4 "localhost:*"))');
    expect(profile).toContain('(allow network-outbound (remote tcp4 "localhost:4322"))');
    expect(profile.match(/network-outbound/gu)).toHaveLength(1);
    expect(profile).toContain('(literal "/private/etc/hosts")');
    expect(run.args.slice(2)).toEqual(["/usr/local/bin/agy", "--input-format", "stream-json"]);
    const folder = run.cwd ?? "";
    expect(folder.startsWith(join(realpathSync(runs), "run-"))).toBe(true);
    // A home of the run's own, its keychains a link to the user's.
    const runHome = run.env["HOME"] ?? "";
    expect(runHome).toBe(join(folder, "home"));
    expect(lstatSync(join(runHome, "Library", "Keychains")).isSymbolicLink()).toBe(true);
    expect(realpathSync(join(runHome, "Library", "Keychains"))).toBe(realpathSync(keychains));
    expect(statSync(join(runHome, ".gemini", "config", "agents")).isDirectory()).toBe(true);
    // The service through the gate, the two hosts through its proxy, its certificate trusted.
    expect(run.env["CLOUD_CODE_URL"]).toBe("http://127.0.0.1:4322/PREFIX");
    expect(run.env["HTTPS_PROXY"]).toBe("http://sondine:k@127.0.0.1:4322");
    expect(run.env["HTTP_PROXY"]).toBe("http://sondine:k@127.0.0.1:4322");
    expect(run.env["SSL_CERT_FILE"]).toBe(join(folder, "gate.pem"));
    expect(readFileSync(join(folder, "gate.pem"), "utf8")).toContain("GATE");
    expect(profile).not.toContain("corp-roots");
    expect(run.env["AGY_CLI_DISABLE_AUTO_UPDATE"]).toBe("true");
    expect(run.env["TMPDIR"]).toBe(join(folder, ".tmp"));
    // No other sign-in, no other way out, no SSH pretence.
    for (const name of [
      "GEMINI_API_KEY",
      "GOOGLE_API_KEY",
      "GOOGLE_APPLICATION_CREDENTIALS",
      "AGY_ADC_AUTH",
      "GEMINI_HOME",
      "SSH_CONNECTION",
      "NO_PROXY",
    ]) {
      expect(run.env[name]).toBeUndefined();
    }
    run.release?.();
    await new Promise((done) => setImmediate(done));
    expect(closed).toBe(1);
    expect(existsSync(folder)).toBe(false);
    // The keychains, behind the link, untouched.
    expect(existsSync(keychains)).toBe(true);
  });

  it("leaves nothing when its making fails: no folder, the gate closed", async () => {
    const parent = mkdtempSync(join(root, "agy-fail-"));
    await expect(
      antigravityConfinement({
        gate: async () => {
          throw new Error("no gate");
        },
        parent,
      })(command()),
    ).rejects.toThrow("no gate");
    expect(readdirSync(parent)).toEqual([]);
    let closed = 0;
    await expect(
      antigravityConfinement({
        gate: async () => ({ ...fakeGate(() => (closed += 1)), port: 70_000 }),
        parent,
      })(command()),
    ).rejects.toThrow("not a port");
    await new Promise((done) => setImmediate(done));
    expect(closed).toBe(1);
    expect(readdirSync(parent)).toEqual([]);
  });

  it("keeps the certificate's key in the gate's memory: never in the run's folder, gone with the gate", async () => {
    let gate: Awaited<ReturnType<typeof startAntigravityGate>> | null = null;
    const run = await antigravityConfinement({
      gate: async () => (gate = await startAntigravityGate({ allowedTools: new Set() })),
      parent: runs,
    })(command());
    const folder = run.cwd ?? "";
    const everything = (path: string): string[] =>
      readdirSync(path).flatMap((name) => {
        const entry = join(path, name);
        const stats = lstatSync(entry);
        return stats.isSymbolicLink() ? [] : stats.isDirectory() ? everything(entry) : [entry];
      });
    expect(readFileSync(join(folder, "gate.pem"), "utf8")).toContain("BEGIN CERTIFICATE");
    for (const file of everything(folder)) {
      expect(readFileSync(file, "utf8")).not.toContain("PRIVATE KEY");
    }
    const port = gate!.port;
    run.release?.();
    // Closed: nothing listens on its port any more.
    await expect
      .poll(
        () =>
          new Promise((done) => {
            const socket = createConnectionTo(port);
            socket.on("connect", () => {
              socket.destroy();
              done("open");
            });
            socket.on("error", () => done("closed"));
          }),
      )
      .toBe("closed");
    expect(existsSync(folder)).toBe(false);
  });
});

describe.skipIf(!mac)(
  "listening on the loopback (Antigravity's own server)",
  { timeout: 60_000 },
  () => {
    it("is refused by default, allowed on IPv4 when asked, never on IPv6", async () => {
      expect(await asProfile("listen", ["127.0.0.1"], {})).toMatch(
        /^listen:Operation not permitted/u,
      );
      expect(await asProfile("listen", ["127.0.0.1"], { listen: true })).toBe("listen:ok\n");
      expect(await asProfile("listen6", ["::1"], { listen: true })).toMatch(
        /^listen6:Operation not permitted/u,
      );
    });
  },
);

describe("a confined run's folder, start to end", () => {
  it("removes a folder whose run locked what is inside (chmod 000, chflags uchg), following no link", () => {
    const folder = newConfinedFolder(runs);
    const locked = join(folder, "locked");
    mkdirSync(join(locked, "deep"), { recursive: true });
    writeFileSync(join(locked, "deep", "file"), "x");
    const trap = join(root, "trap-unlock");
    mkdirSync(trap, { recursive: true });
    writeFileSync(join(trap, "kept"), "kept");
    chmodSync(trap, 0o700);
    symlinkSync(trap, join(locked, "link"));
    chmodSync(join(locked, "deep"), 0o000);
    chmodSync(locked, 0o000);
    if (mac) {
      chmodSync(locked, 0o700);
      writeFileSync(join(folder, "immutable"), "x");
      execFileSyncQuiet("/usr/bin/chflags", ["uchg", join(folder, "immutable")]);
      chmodSync(locked, 0o000);
    }
    expect(removeConfinedFolder(folder)).toBe("removed");
    expect(existsSync(folder)).toBe(false);
    // The link's target untouched, its mode too.
    expect(readFileSync(join(trap, "kept"), "utf8")).toBe("kept");
    expect(lstatSync(trap).mode & 0o777).toBe(0o700);
  });

  it("never throws from release, even when nothing can be removed", () => {
    const reasons: string[] = [];
    const command = claudeConfinement({
      proxy: { port: 4321, admit: () => ({ url: "http://sondine:k@127.0.0.1:4321", revoke() {} }) },
      parent: runs,
      cleanupRefused: (reason) => reasons.push(reason),
    })({ executable: "/bin/bash", args: [], workDirectory: work, env: {} });
    const folder = command.cwd ?? "";
    // Its parent made unwritable: the folder cannot go.
    chmodSync(runs, 0o500);
    try {
      expect(() => command.release?.()).not.toThrow();
    } finally {
      chmodSync(runs, 0o700);
    }
    expect(reasons).toEqual(["stuck"]);
    expect(removeConfinedFolder(folder)).toBe("removed");
  });

  it("takes no parent anyone else may enter", () => {
    const shared = join(root, "shared-parent");
    mkdirSync(shared, { mode: 0o755 });
    chmodSync(shared, 0o755);
    expect(() => newConfinedFolder(shared)).toThrow("confined-parent-not-a-folder");
  });

  it("sweeps a crashed core's folders at start, never a live one's, never through a link", () => {
    const parent = join(root, "sweep");
    const mine = newConfinedFolder(parent);
    // A dead process's folder, a live one's (this test's parent process), a link.
    const dead = join(parent, "run-999999-dead");
    mkdirSync(dead, { mode: 0o700 });
    const live = join(parent, `run-${process.ppid}-live`);
    mkdirSync(live, { mode: 0o700 });
    const trap = join(root, "trap-sweep");
    mkdirSync(trap, { recursive: true });
    writeFileSync(join(trap, "kept"), "kept");
    symlinkSync(trap, join(parent, "run-999998-link"));
    expect(sweepConfinedFolders(parent)).toBe(1);
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(live)).toBe(true);
    expect(existsSync(mine)).toBe(true);
    expect(existsSync(join(trap, "kept"))).toBe(true);
  });
});

function execFileSyncQuiet(file: string, args: readonly string[]): void {
  execFileSync(file, [...args], { stdio: "ignore" });
}
