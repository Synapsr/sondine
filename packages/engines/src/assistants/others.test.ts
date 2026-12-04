import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { detectOtherProviders, versionOf } from "./others.ts";

// The other CLIs as Settings ▸ IA shows them (ADR 063): found or not, their
// version, and Codex's sign-in from its status command alone. Fake CLIs.

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sondine-others-test-"));
  const script = (name: string, body: string) => {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  script(
    "codex",
    'if [ "$1" = "--version" ]; then echo "codex-cli 0.171.0"; else echo "Logged in using ChatGPT" >&2; fi',
  );
  script("agy", 'echo "1.5.16"');
  script("opencode", 'echo "nope" >&2; exit 2');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the other AI CLIs", () => {
  it("reads versions the way each CLI prints them", () => {
    expect(versionOf("codex-cli 0.171.0")).toBe("0.171.0");
    expect(versionOf("opencode v2.3.2")).toBe("2.3.2");
    expect(versionOf("1.5.16")).toBe("1.5.16");
    expect(versionOf("unknown")).toBeNull();
  });

  it("says what is installed, its version and Codex's sign-in, and lists the absent ones that always show", async () => {
    const found = new Set(["codex", "agy", "opencode"]);
    const statuses = await detectOtherProviders(async (name) => ({
      executable: found.has(name) ? join(dir, name) : null,
      env: { PATH: "/usr/bin:/bin" },
    }));
    expect(statuses).toEqual([
      {
        id: "codex",
        always: true,
        executable: join(dir, "codex"),
        version: "0.171.0",
        signedIn: true,
      },
      {
        id: "antigravity",
        always: true,
        executable: join(dir, "agy"),
        version: "1.5.16",
        signedIn: null,
      },
      { id: "cursor", always: true, executable: null, version: null, signedIn: null },
      { id: "gemini", always: false, executable: null, version: null, signedIn: null },
      {
        id: "opencode",
        always: false,
        executable: join(dir, "opencode"),
        version: null,
        signedIn: null,
      },
    ]);
  });

  it.skipIf(process.platform !== "darwin")(
    "asks each one confined: its own folder read, nothing else read or written (ADR 063)",
    async () => {
      const root = join(dir, "confined");
      const home = join(root, "home");
      const work = join(root, "work");
      const bin = join(root, "bin");
      for (const folder of [join(home, ".codex"), join(home, "Documents"), work, bin]) {
        mkdirSync(folder, { recursive: true });
      }
      writeFileSync(join(home, ".codex", "state"), "signed-in");
      writeFileSync(join(home, "Documents", "secret.txt"), "SECRET");
      // npm-style CLIs: node scripts, started through /usr/bin/env.
      const script = (name: string, body: string) => {
        writeFileSync(join(bin, name), `#!/usr/bin/env node\n${body}\n`);
        chmodSync(join(bin, name), 0o755);
      };
      script(
        "codex",
        `const fs = require("node:fs");
const home = process.env.HOME;
let leaked = "";
try { leaked = fs.readFileSync(home + "/Documents/secret.txt", "utf8"); } catch {}
try { fs.writeFileSync(home + "/planted", "x"); } catch {}
if (process.argv[2] === "--version") console.log("codex-cli 0.171.0" + leaked);
else {
  console.error("WARNING: proceeding, even though we could not create PATH aliases");
  console.error(fs.readFileSync(home + "/.codex/state", "utf8") === "signed-in" ? "Logged in using ChatGPT" + leaked : "Not logged in");
}`,
      );
      script(
        "agy",
        `let leaked = "";
try { leaked = require("node:fs").readFileSync(process.env.HOME + "/.codex/state", "utf8"); } catch {}
console.log("1.5.16" + leaked);`,
      );
      const env = { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home };
      const statuses = await detectOtherProviders(
        async (name) => ({
          executable: ["codex", "agy"].includes(name) ? join(bin, name) : null,
          env,
        }),
        { confined: { parent: join(root, "runs") } },
      );
      // Codex read its own folder; agy did not read Codex's; nobody read the home's documents.
      expect(statuses.find((status) => status.id === "codex")).toMatchObject({
        version: "0.171.0",
        signedIn: true,
      });
      expect(statuses.find((status) => status.id === "antigravity")).toMatchObject({
        version: "1.5.16",
      });
      expect(JSON.stringify(statuses)).not.toContain("SECRET");
      expect(existsSync(join(home, "planted"))).toBe(false);
      // The same, unconfined: the probes do reach the home (the test can fail).
      const free = await detectOtherProviders(async (name) => ({
        executable: name === "codex" ? join(bin, name) : null,
        env,
      }));
      expect(free.find((status) => status.id === "codex")?.version).toBe("0.171.0");
      expect(existsSync(join(home, "planted"))).toBe(true);
    },
  );
});
