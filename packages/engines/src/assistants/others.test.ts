import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
});
