import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { codexAccountKind, createCodexProvider } from "./codex-detect.ts";

// Codex's detection (ADR 063) against test/fake-codex.ts as `codex
// app-server`, with a synthetic sign-in: who is signed in and which models
// it offers, the sign-in never renewed nor rewritten.

const fake = resolve(import.meta.dirname, "../../test/fake-codex.ts");
const NOW = Date.UTC(2026, 11, 4, 22, 0, 0);

const jwt = (expMs: number, claims: Record<string, unknown> = {}) =>
  [
    Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url"),
    Buffer.from(JSON.stringify({ exp: Math.floor(expMs / 1000), ...claims })).toString("base64url"),
    "signature",
  ].join(".");

let dir: string;
let launcher: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sondine-codex-detect-test-"));
  launcher = join(dir, "codex");
  writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(launcher, 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A CODEX_HOME holding a ChatGPT sign-in whose token expires at `expMs`. */
function signedIn(expMs: number): string {
  const home = mkdtempSync(join(dir, "home-"));
  writeFileSync(
    join(home, "auth.json"),
    JSON.stringify({
      OPENAI_API_KEY: null,
      tokens: {
        id_token: jwt(expMs, {
          email: "id@example.com",
          "https://api.openai.com/auth": { chatgpt_plan_type: "team" },
        }),
        access_token: jwt(expMs),
        refresh_token: "synthetic-refresh",
        account_id: "account-1",
      },
      last_refresh: new Date(NOW).toISOString(),
    }),
  );
  return home;
}

const provider = (home: string, extra: Record<string, string> = {}) => {
  const record = join(dir, `record-${Math.random().toString(36).slice(2)}.jsonl`);
  return {
    record,
    codex: createCodexProvider({
      locate: async () => ({
        executable: launcher,
        env: {
          PATH: process.env["PATH"] ?? "",
          CODEX_HOME: home,
          FAKE_CODEX_RECORD: record,
          FAKE_CODEX_RENEWED: "would-be-renewed",
          ...extra,
        },
      }),
      detectDirectory: dir,
      detectTimeoutMs: 5_000,
      now: () => NOW,
    }),
  };
};

describe("Codex, detected", () => {
  it("says who is signed in and which models it offers, the sign-in neither renewed nor rewritten", async () => {
    const home = signedIn(NOW + 60 * 60_000);
    const auth = join(home, "auth.json");
    const before = { mtime: statSync(auth).mtimeMs, text: readFileSync(auth, "utf8") };
    const { codex, record } = provider(home);
    const status = await codex.detect();
    expect(status).toMatchObject({
      provider: "codex",
      name: "Codex",
      state: "ready",
      version: "0.171.0",
      home,
      account: { email: "someone@example.com", plan: "plus", kind: "personal" },
      problem: null,
    });
    // The hidden model is not offered.
    expect(status.models).toEqual([
      {
        id: "gpt-test",
        name: "GPT-Test",
        description: "A synthetic model.",
        efforts: ["low", "high"],
        defaultEffort: "low",
        isDefault: true,
        recommendation: null,
      },
    ]);
    const asked = readFileSync(record, "utf8")
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as { method: string; params: unknown; remoteControlOff: boolean },
      );
    // Remote control off for this run (ADR 063).
    expect(asked.every((call) => call.remoteControlOff)).toBe(true);
    expect(asked.map((call) => call.method)).toEqual([
      "initialize",
      "initialized",
      "account/read",
      "model/list",
    ]);
    // Never asked to renew.
    expect(asked.find((call) => call.method === "account/read")?.params).toEqual({});
    expect(statSync(auth).mtimeMs).toBe(before.mtime);
    expect(readFileSync(auth, "utf8")).toBe(before.text);
  });

  it("asks Codex nothing while its token is about to expire, and keeps it signed in: the journal renews it", async () => {
    // Nothing found before: who the sign-in names, read from the file.
    const home = signedIn(NOW + 10 * 60_000);
    const { codex, record } = provider(home);
    expect(await codex.detect()).toMatchObject({
      state: "ready",
      version: null,
      account: { email: "id@example.com", plan: "team", kind: "business" },
      models: [],
      problem: null,
    });
    expect(existsSync(record)).toBe(false);
    // Found before, for that account: what was found.
    let at = NOW;
    const fresh = signedIn(NOW + 30 * 60_000);
    const later = provider(fresh);
    const remembering = createCodexProvider({
      locate: async () => ({
        executable: launcher,
        env: {
          PATH: process.env["PATH"] ?? "",
          CODEX_HOME: fresh,
          FAKE_CODEX_RECORD: later.record,
        },
      }),
      detectDirectory: dir,
      detectTimeoutMs: 5_000,
      now: () => at,
    });
    const found = await remembering.detect();
    expect(found).toMatchObject({ state: "ready", version: "0.171.0" });
    const asked = readFileSync(later.record, "utf8");
    at = NOW + 20 * 60_000;
    expect(await remembering.detect()).toEqual(found);
    expect(readFileSync(later.record, "utf8")).toBe(asked);
  });

  it("tells a missing CLI, nobody signed in, an API key and an old version apart", async () => {
    const missing = createCodexProvider({
      locate: async () => ({ executable: null, env: {} }),
    });
    expect((await missing.detect()).state).toBe("missing");
    expect((await provider(mkdtempSync(join(dir, "empty-"))).codex.detect()).state).toBe(
      "signed-out",
    );
    const fresh = () => signedIn(NOW + 60 * 60_000);
    expect((await provider(fresh(), { FAKE_CODEX_MODE: "api-key" }).codex.detect()).state).toBe(
      "signed-out",
    );
    expect((await provider(fresh(), { FAKE_CODEX_MODE: "old" }).codex.detect()).state).toBe(
      "unsupported",
    );
  });

  it("writes the journal alone: no « Demander » session", () => {
    expect(() =>
      provider(signedIn(NOW)).codex.open(
        { model: "x", effort: null, instructions: "", workingDirectory: dir, tools: null },
        () => undefined,
      ),
    ).toThrow();
  });

  it("names a company's plan apart from a personal one", () => {
    expect(codexAccountKind("plus")).toBe("personal");
    expect(codexAccountKind("pro")).toBe("personal");
    expect(codexAccountKind(null)).toBe("personal");
    expect(codexAccountKind("business")).toBe("business");
    expect(codexAccountKind("enterprise")).toBe("business");
  });
});
