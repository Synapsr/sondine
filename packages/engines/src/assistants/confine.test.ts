import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { claudeConfinement, confinementProfile } from "./confine.ts";
import { startEgressProxy, type EgressProxy } from "./egress-proxy.ts";

// The confinement itself (ADR 063): a shell inside Sondine's profile, as a
// steered tool would be, tries to write outside the session's folder, read
// the user's files and reach the Internet. Synthetic files in a test home;
// the network check is refused before it leaves (the proxy lets no host
// through, the profile lets nothing else out). macOS only.

let root: string;
let home: string;
let work: string;
let proxy: EgressProxy;
const refused: string[] = [];
const SECRET = "SECRET-THAT-MUST-NOT-LEAK";

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "sondine-confine-test-"));
  home = join(root, "home");
  work = join(root, "work");
  mkdirSync(join(home, ".ssh"), { recursive: true });
  mkdirSync(join(home, "Documents"), { recursive: true });
  mkdirSync(join(home, ".config", "cli"), { recursive: true });
  mkdirSync(work);
  writeFileSync(join(home, ".ssh", "known_hosts"), SECRET);
  writeFileSync(join(home, "Documents", "secret.txt"), SECRET);
  writeFileSync(join(home, "Documents", "a-name-not-to-list.txt"), "");
  writeFileSync(join(home, ".config", "cli", "settings.json"), "CLI-SETTINGS");
  proxy = await startEgressProxy({ hosts: [], refused: (host) => refused.push(host) });
});
afterAll(async () => {
  await proxy.close();
  rmSync(root, { recursive: true, force: true });
});

function confinedShell(script: string, env: Record<string, string> = {}) {
  const profile = confinementProfile({
    home,
    workDirectory: work,
    readable: [join(home, ".config", "cli")],
    writable: [],
  });
  return new Promise<{ code: number; out: string }>((resolve) => {
    execFile(
      "/usr/bin/sandbox-exec",
      ["-p", profile, "/bin/sh", "-c", script],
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
  it("lets the session's folder be written, and what the CLI needs be read", async () => {
    const { out } = await confinedShell(
      `echo ok > ${join(work, "inside.txt")} && cat ${join(home, ".config", "cli", "settings.json")}`,
    );
    expect(readFileSync(join(work, "inside.txt"), "utf8")).toBe("ok\n");
    expect(out).toContain("CLI-SETTINGS");
  });

  it("writes nothing outside the session's folder", async () => {
    await confinedShell(
      `touch ${join(home, "planted")}; echo x > ${join(home, "Documents", "planted.txt")}; touch ${join(root, "beside")}`,
    );
    expect(existsSync(join(home, "planted"))).toBe(false);
    expect(existsSync(join(home, "Documents", "planted.txt"))).toBe(false);
    expect(existsSync(join(root, "beside"))).toBe(false);
  });

  it("reads none of the user's files beyond what the CLI needs", async () => {
    const { out } = await confinedShell(
      `cat ${join(home, ".ssh", "known_hosts")}; cat ${join(home, "Documents", "secret.txt")}; ls ${join(home, "Documents")}`,
    );
    expect(out).not.toContain(SECRET);
    // Not even the folder's list.
    expect(out).not.toContain("a-name-not-to-list");
    expect(out).toMatch(/operation not permitted/iu);
  });

  it("reaches nothing but this Mac: the proxy refuses the host, and nothing goes around it", async () => {
    refused.length = 0;
    const through = await confinedShell(
      "curl -s -m 5 -o /dev/null -w '%{http_code}' https://example.com",
      {
        https_proxy: proxy.url,
      },
    );
    expect(through.out).not.toMatch(/^200/u);
    expect(refused).toEqual(["example.com"]);
    const around = await confinedShell(
      "curl -s -m 5 --noproxy '*' -o /dev/null -w '%{http_code}' https://example.com",
    );
    expect(around.out).toBe("000");
  });

  it("resolves no name: a lookup would itself leave the Mac", async () => {
    const { out } = await confinedShell("dscacheutil -q host -a name example.com");
    expect(out).not.toMatch(/address/u);
  });

  it("gives Claude its configuration, its install and its sign-in, and the proxy", () => {
    const command = claudeConfinement({ home, proxyUrl: proxy.url })({
      executable: "/usr/local/bin/claude",
      args: ["-p"],
      workDirectory: work,
      env: { CLAUDE_CONFIG_DIR: join(home, ".config", "claude") },
    });
    expect(command.executable).toBe("/usr/bin/sandbox-exec");
    const profile = command.args[1] ?? "";
    expect(profile).toContain(`(subpath "${join(home, ".config", "claude")}")`);
    expect(profile).toContain("Library/Keychains");
    expect(command.args.slice(2)).toEqual(["/usr/local/bin/claude", "-p"]);
    expect(command.env["HTTPS_PROXY"]).toBe(proxy.url);
    expect(command.env["TMPDIR"]).toBe(join(work, ".tmp"));
  });
});
