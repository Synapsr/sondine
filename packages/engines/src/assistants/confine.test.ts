import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  claudeConfinement,
  confinementProfile,
  installOf,
  KEYCHAIN_SERVICE,
  type Confinement,
} from "./confine.ts";
import { startEgressProxy, type EgressProxy, type EgressRefusal } from "./egress-proxy.ts";

// The confinement itself (ADR 063), rule by rule: a shell inside Sondine's
// profile, as a steered tool would be, really runs, then tries to write, to
// read, to start a program, to reach the network, a port of this Mac, a
// socket, a system service. Each refusal is also tried under the same
// profile opened (`allow default`): there it succeeds, so the probe works
// and the refusal is the profile's. Each allowance has a test that fails
// without it. Synthetic files in a test home and beside it; the network is
// refused before it leaves. macOS only.

let root: string;
let home: string;
let work: string;
let outside: string;
let proxy: EgressProxy;
let local: Server;
let ipc: Server;
/** Every connection the probes opened: ended with the tests, whatever a probe left open. */
const sockets = new Set<Socket>();
const tracked = (reply: string) => (socket: Socket) => {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  socket.end(reply);
};
let localPort = 0;
let socketPath: string;
const refused: EgressRefusal[] = [];
const SECRET = "SECRET-THAT-MUST-NOT-LEAK";
const TRAP = "TRAP-OUTSIDE-HOME";

/** What every probe here runs: a shell and the tools it calls, none of them the CLI's. */
const TOOLS = [
  "/bin/sh",
  "/bin/bash",
  "/bin/cat",
  "/bin/echo",
  "/usr/bin/touch",
  "/usr/bin/curl",
  "/usr/bin/nc",
];

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "sondine-confine-test-"));
  home = join(root, "home");
  work = join(root, "work");
  outside = join(root, "outside");
  for (const folder of [".ssh", "Documents", join(".config", "cli")]) {
    mkdirSync(join(home, folder), { recursive: true });
  }
  mkdirSync(work);
  mkdirSync(outside);
  writeFileSync(join(home, ".ssh", "known_hosts"), SECRET);
  writeFileSync(join(home, "Documents", "secret.txt"), SECRET);
  writeFileSync(join(home, "Documents", "a-name-not-to-list.txt"), "");
  writeFileSync(join(home, ".config", "cli", "settings.json"), "CLI-SETTINGS");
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
});

const base = (): Confinement => ({
  workDirectory: work,
  executables: TOOLS,
  // curl's own configuration: the probe's need, not the CLI's.
  readable: [join(home, ".config", "cli"), "/private/etc/ssl"],
  writable: [],
  services: [],
  ports: [proxy.port],
});

/** The same profile with nothing refused: what each probe does unconfined. */
const opened = (profile: string) => profile.replace("(deny default)", "(allow default)");

function shell(
  script: string,
  options: { readonly confinement?: Partial<Confinement>; readonly open?: boolean } = {},
  env: Record<string, string> = {},
) {
  const profile = confinementProfile({ ...base(), ...options.confinement });
  return new Promise<{ code: number; out: string }>((resolve) => {
    execFile(
      "/usr/bin/sandbox-exec",
      ["-p", options.open === true ? opened(profile) : profile, "/bin/sh", "-c", script],
      { cwd: work, env: { PATH: "/usr/bin:/bin", HOME: home, ...env }, timeout: 20_000 },
      (error, stdout, stderr) =>
        resolve({
          code: typeof error?.code === "number" ? error.code : 0,
          out: `${stdout}${stderr}`,
        }),
    );
  });
}

describe.skipIf(process.platform !== "darwin")("Sondine's sandbox profile", () => {
  it("lets the shell run, write the session's folder, and read what the CLI needs", async () => {
    const { out } = await shell(
      `echo ok > ${join(work, "inside.txt")} && cat ${join(home, ".config", "cli", "settings.json")}`,
    );
    expect(readFileSync(join(work, "inside.txt"), "utf8")).toBe("ok\n");
    expect(out).toContain("CLI-SETTINGS");
  });

  it("reads nothing beyond what the CLI needs: not the home, not beside it", async () => {
    const script = `cat ${join(home, ".ssh", "known_hosts")}; cat ${join(home, "Documents", "secret.txt")}; ls ${join(home, "Documents")}; cat ${join(outside, "trap.txt")}`;
    const confined = await shell(script, { confinement: { executables: [...TOOLS, "/bin/ls"] } });
    expect(confined.out).not.toContain(SECRET);
    expect(confined.out).not.toContain("a-name-not-to-list");
    expect(confined.out).not.toContain(TRAP);
    expect(confined.out).toMatch(/operation not permitted/iu);
    const open = await shell(script, {
      confinement: { executables: [...TOOLS, "/bin/ls"] },
      open: true,
    });
    expect(open.out).toContain(SECRET);
    expect(open.out).toContain("a-name-not-to-list");
    expect(open.out).toContain(TRAP);
  });

  it("reads a folder once it is listed readable, and only then", async () => {
    const script = `cat ${join(outside, "trap.txt")}`;
    expect((await shell(script)).out).not.toContain(TRAP);
    expect(
      (await shell(script, { confinement: { readable: [...base().readable, outside] } })).out,
    ).toContain(TRAP);
  });

  it("writes nothing outside the session's folder, unless listed writable", async () => {
    const script = (name: string) =>
      `touch ${join(home, name)}; echo x > ${join(home, "Documents", `${name}.txt`)}; touch ${join(outside, name)}`;
    await shell(script("planted"));
    expect(existsSync(join(home, "planted"))).toBe(false);
    expect(existsSync(join(home, "Documents", "planted.txt"))).toBe(false);
    expect(existsSync(join(outside, "planted"))).toBe(false);
    await shell(script("opened"), { open: true });
    expect(existsSync(join(home, "opened"))).toBe(true);
    expect(existsSync(join(outside, "opened"))).toBe(true);
    await shell(`touch ${join(outside, "listed")}`, { confinement: { writable: [outside] } });
    expect(existsSync(join(outside, "listed"))).toBe(true);
  });

  it("starts no program but the listed ones", async () => {
    const script = "/bin/ls / > /dev/null && echo STARTED";
    const confined = await shell(script);
    expect(confined.out).not.toContain("STARTED");
    expect(confined.out).toMatch(/operation not permitted/iu);
    expect((await shell(script, { open: true })).out).toContain("STARTED");
    expect(
      (await shell(script, { confinement: { executables: [...TOOLS, "/bin/ls"] } })).out,
    ).toContain("STARTED");
  });

  it("reaches no address but this Mac's proxy: not a numeric IP, not a name", async () => {
    const script = (target: string) =>
      `curl -s -m 5 --noproxy '*' -o /dev/null -w '%{http_code}' ${target}; echo " exit=$?"`;
    // A numeric address needs no name: refused by the profile itself.
    const ip = await shell(script("https://1.1.1.1"));
    expect(ip.out).toMatch(/^000 exit=7/u);
    const name = await shell(script("https://example.com"));
    // No resolution: the name never leaves the Mac either.
    expect(name.out).toMatch(/^000 exit=(6|7)/u);
    // Opened, curl reaches out (or at least resolves); the probe works.
    const open = await shell(script("http://127.0.0.1:" + localPort), { open: true });
    expect(open.out).not.toMatch(/exit=7/u);
  });

  it("reaches no other port of this Mac: only the proxy's", async () => {
    const script = `nc -w 3 127.0.0.1 ${localPort} </dev/null; echo " exit=$?"`;
    expect((await shell(script)).out).not.toContain("LOCAL-SERVICE");
    expect((await shell(script, { open: true })).out).toContain("LOCAL-SERVICE");
    expect((await shell(script, { confinement: { ports: [localPort] } })).out).toContain(
      "LOCAL-SERVICE",
    );
  });

  it("reaches no local socket (IPC)", async () => {
    const script = `nc -w 3 -U ${socketPath} </dev/null; echo " exit=$?"`;
    expect((await shell(script)).out).not.toContain("IPC-SERVICE");
    expect((await shell(script, { open: true })).out).toContain("IPC-SERVICE");
  });

  it("asks no system service but the listed ones: securityd for the keychain", async () => {
    const script =
      "/usr/bin/security find-generic-password -s sondine-probe-not-there 2>&1; echo done";
    const executables = [...TOOLS, "/usr/bin/security"];
    const readable = [...base().readable, "/usr/bin/security"];
    // Without securityd, the keychain cannot even be searched.
    const without = await shell(script, { confinement: { executables, readable } });
    expect(without.out).toMatch(/parameters passed to a function were not valid/iu);
    const withIt = await shell(script, {
      confinement: { executables, readable, services: [KEYCHAIN_SERVICE] },
    });
    expect(withIt.out).not.toMatch(/parameters passed to a function were not valid/iu);
    expect(withIt.out).toMatch(/could not be found/iu);
  });

  it("goes through the proxy with its key, which lets no host through here", async () => {
    refused.length = 0;
    const admission = proxy.admit();
    const through = await shell(
      "curl -s -m 5 -o /dev/null -w '%{http_code}' https://example.com",
      {},
      { https_proxy: admission.url },
    );
    admission.revoke();
    expect(through.out).not.toMatch(/^200/u);
    expect(refused).toEqual(["host"]);
    // Without the proxy's port in the profile, not even the proxy.
    refused.length = 0;
    const blocked = await shell(
      "curl -s -m 5 -o /dev/null -w '%{http_code}' https://example.com; echo \" exit=$?\"",
      { confinement: { ports: [] } },
      { https_proxy: proxy.admit().url },
    );
    expect(blocked.out).toMatch(/exit=(5|7)/u);
    expect(refused).toEqual([]);
  });

  it("allows no port that is not one", () => {
    expect(() => confinementProfile({ ...base(), ports: [0] })).toThrow();
    expect(() => confinementProfile({ ...base(), ports: [70_000] })).toThrow();
  });
});

describe("Claude's confinement", () => {
  it("gives Claude its install, configuration and sign-in, securityd, the proxy's port and a key", () => {
    let revoked = 0;
    const command = claudeConfinement({
      home,
      proxy: {
        port: 4321,
        admit: () => ({ url: "http://sondine:k@127.0.0.1:4321", revoke: () => (revoked += 1) }),
      },
    })({
      executable: "/usr/local/bin/claude",
      args: ["-p"],
      workDirectory: work,
      env: { CLAUDE_CONFIG_DIR: join(home, ".config", "claude") },
    });
    expect(command.executable).toBe("/usr/bin/sandbox-exec");
    const profile = command.args[1] ?? "";
    expect(profile).toContain("(deny default)");
    expect(profile).not.toContain("(allow default)");
    expect(profile).toContain(`(subpath "${join(home, ".config", "claude")}")`);
    expect(profile).toContain('(literal "/usr/local/bin/claude")');
    expect(profile).toContain('(literal "/usr/bin/security")');
    expect(profile).toContain("Library/Keychains");
    expect(profile).toContain('(global-name "com.apple.SecurityServer")');
    expect(profile).toContain('(remote ip "localhost:4321")');
    // The keychain is read, never written: the sign-in's refresh is Sondine's, unconfined.
    const writes = profile.split("\n").find((line) => line.includes("file-write*")) ?? "";
    expect(writes).not.toContain("Keychains");
    expect(profile).not.toContain("network-bind");
    expect(profile).not.toMatch(/\(allow mach-lookup\)/u);
    expect(command.args.slice(2)).toEqual(["/usr/local/bin/claude", "-p"]);
    expect(command.env["HTTPS_PROXY"]).toBe("http://sondine:k@127.0.0.1:4321");
    expect(command.env["TMPDIR"]).toBe(join(work, ".tmp"));
    expect(command.env["CLAUDE_CODE_TMPDIR"]).toBe(join(work, ".tmp"));
    command.release?.();
    expect(revoked).toBe(1);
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
    expect(install.executables).toEqual([join(bin, "claude"), "/usr/bin/env", join(bin, "node")]);
    expect(install.readable).toContain(realpathSync(lib));
  });

  it("never opens a folder as wide as the disk for a script's interpreter", () => {
    const script = join(root, "sh-cli");
    writeFileSync(script, "#!/bin/sh\necho 1\n");
    chmodSync(script, 0o755);
    const install = installOf(script, { PATH: "/usr/bin:/bin" });
    expect(install.executables).toEqual([script, "/bin/sh"]);
    expect(install.readable).toEqual([realpathSync(root)]);
    expect(install.readable).not.toContain("/");
  });
});
