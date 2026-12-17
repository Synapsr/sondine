import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CODEX_FRESH_MARGIN_MS,
  codexAuthFile,
  codexHome,
  codexSignInFresh,
  codexSignInRefresher,
  readCodexSignIn,
  refreshCodexSignIn,
  type CodexSignIn,
} from "./codex.ts";

// Codex's sign-in as Sondine reads and keeps it fresh (ADR 063), against
// synthetic tokens and test/fake-codex.ts as `codex app-server`.

const fake = resolve(import.meta.dirname, "../../test/fake-codex.ts");
const NOW = Date.UTC(2026, 11, 4, 22, 0, 0);

/** A synthetic JWT whose `exp` is `expMs`: never a real token. */
const jwt = (expMs: number | null, claims: Record<string, unknown> = {}) =>
  [
    Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url"),
    Buffer.from(
      JSON.stringify({ ...(expMs === null ? {} : { exp: Math.floor(expMs / 1000) }), ...claims }),
    ).toString("base64url"),
    "signature",
  ].join(".");

let dir: string;
let launcher: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sondine-codex-test-"));
  launcher = join(dir, "codex");
  writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(launcher, 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A CODEX_HOME holding `auth`, as Codex writes it. */
function home(auth: unknown): string {
  const folder = mkdtempSync(join(dir, "home-"));
  writeFileSync(join(folder, "auth.json"), JSON.stringify(auth));
  return folder;
}

const chatgpt = (access: string, lastRefresh = new Date(NOW).toISOString()) => ({
  OPENAI_API_KEY: null,
  tokens: {
    id_token: jwt(null, { email: "someone@example.com" }),
    access_token: access,
    refresh_token: "synthetic-refresh",
    account_id: "account-1",
  },
  last_refresh: lastRefresh,
});

describe("Codex's sign-in, read", () => {
  it("is found in CODEX_HOME, else ~/.codex", () => {
    expect(codexHome({ CODEX_HOME: "/x/codex", HOME: "/Users/t" })).toBe("/x/codex");
    expect(codexHome({ HOME: "/Users/t" })).toBe("/Users/t/.codex");
    expect(codexHome({})).toBeNull();
  });

  it("takes the access token and its account, never the refresh token", () => {
    const access = jwt(NOW + 60 * 60_000);
    const signIn = readCodexSignIn({ CODEX_HOME: home(chatgpt(access)) });
    expect(signIn).toEqual({
      accessToken: access,
      accountId: "account-1",
      expiresAtMs: Math.floor((NOW + 60 * 60_000) / 1000) * 1000,
      lastRefreshMs: NOW,
    });
    expect(JSON.stringify(signIn)).not.toContain("synthetic-refresh");
  });

  it("is none for an API key, another kind of sign-in, or a store it cannot read", () => {
    expect(readCodexSignIn({ CODEX_HOME: home({ OPENAI_API_KEY: "sk-synthetic" }) })).toBeNull();
    expect(
      readCodexSignIn({ CODEX_HOME: home({ ...chatgpt(jwt(null)), auth_mode: "apikey" }) }),
    ).toBeNull();
    // The keychain: no auth.json.
    expect(readCodexSignIn({ CODEX_HOME: mkdtempSync(join(dir, "empty-")) })).toBeNull();
  });
});

/** A sign-in with this expiry and last renewal, its token synthetic. */
const signIn = (expiresAtMs: number | null, lastRefreshMs: number | null): CodexSignIn => ({
  accessToken: "synthetic",
  accountId: "account-1",
  expiresAtMs,
  lastRefreshMs,
});

describe("Codex's sign-in, fresh enough for a confined run", () => {
  it("lasts longer than the margin, which is longer than Codex's own 5 minutes", () => {
    expect(CODEX_FRESH_MARGIN_MS).toBeGreaterThan(5 * 60_000);
    expect(codexSignInFresh(signIn(NOW + CODEX_FRESH_MARGIN_MS + 1_000, null), NOW)).toBe(true);
    expect(codexSignInFresh(signIn(NOW + CODEX_FRESH_MARGIN_MS - 1_000, NOW), NOW)).toBe(false);
  });

  it("without an expiry, was renewed less than 8 days ago", () => {
    const day = 24 * 60 * 60_000;
    expect(codexSignInFresh(signIn(null, NOW - 7 * day), NOW)).toBe(true);
    expect(codexSignInFresh(signIn(null, NOW - 9 * day), NOW)).toBe(false);
    expect(codexSignInFresh(signIn(null, null), NOW)).toBe(false);
  });
});

describe("Codex's sign-in, renewed by Codex itself", () => {
  it("asks `codex app-server` to renew it, in an empty folder removed after, and nothing more; remote control off, the process gone", async () => {
    const codexHomeFolder = home(chatgpt(jwt(NOW + 60_000)));
    const record = join(dir, "refresh-record.jsonl");
    const parent = mkdtempSync(join(dir, "refresh-"));
    const renewed = jwt(NOW + 10 * 24 * 60 * 60_000);
    let pid = 0;
    await refreshCodexSignIn({
      onStarted: (started) => (pid = started),
      executable: launcher,
      env: {
        PATH: process.env["PATH"] ?? "",
        CODEX_HOME: codexHomeFolder,
        FAKE_CODEX_RECORD: record,
        FAKE_CODEX_RENEWED: renewed,
      },
      parent,
    });
    const asked = readFileSync(record, "utf8")
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            method: string;
            params: unknown;
            cwd: string;
            remoteControlOff: boolean;
          },
      );
    // Remote control off for this run, and the app server gone once it answered.
    expect(asked.every((call) => call.remoteControlOff)).toBe(true);
    expect(pid).toBeGreaterThan(0);
    expect(() => process.kill(pid, 0)).toThrow();
    expect(asked.map((call) => call.method)).toEqual(["initialize", "initialized", "account/read"]);
    expect(asked[2]!.params).toEqual({ refreshToken: true });
    expect(realpathSync(join(asked[0]!.cwd, ".."))).toBe(realpathSync(parent));
    expect(readdirSync(parent)).toEqual([]);
    expect(readCodexSignIn({ CODEX_HOME: codexHomeFolder })?.accessToken).toBe(renewed);
  });

  it("uses a fresh sign-in as it is; renews a stale one once for starts that ask together", async () => {
    let renewals = 0;
    let current: CodexSignIn = {
      accessToken: "stale",
      accountId: "account-1",
      expiresAtMs: NOW + 60_000,
      lastRefreshMs: NOW,
    };
    const refresher = codexSignInRefresher({
      now: () => NOW,
      read: () => current,
      refresh: async () => {
        renewals += 1;
        await new Promise((done) => setTimeout(done, 50));
        current = { ...current, accessToken: "renewed", expiresAtMs: NOW + 60 * 60_000 };
      },
    });
    const command = { executable: launcher, env: {}, parent: dir };
    const [first, second] = await Promise.all([refresher(command), refresher(command)]);
    expect(renewals).toBe(1);
    expect(first?.accessToken).toBe("renewed");
    expect(second?.accessToken).toBe("renewed");
    expect((await refresher(command))?.accessToken).toBe("renewed");
    expect(renewals).toBe(1);
  });

  it("is none when it could not be renewed: the request fails « sign-in », never unconfined", async () => {
    const problems: string[] = [];
    const refresher = codexSignInRefresher({
      now: () => NOW,
      read: () => ({
        accessToken: "stale",
        accountId: "account-1",
        expiresAtMs: NOW + 60_000,
        lastRefreshMs: NOW,
      }),
      refresh: async () => undefined,
      problem: (what) => problems.push(what),
    });
    expect(await refresher({ executable: launcher, env: {}, parent: dir })).toBeNull();
    expect(problems).toEqual(["refresh-failed"]);
  });
});

describe("the throwaway sign-in a confined Codex reads", () => {
  it("holds the access token alone, as Codex's own ChatGPT sign-in", () => {
    const access = jwt(NOW + 60 * 60_000);
    const file = JSON.parse(
      codexAuthFile(
        { accessToken: access, accountId: "account-1", expiresAtMs: null, lastRefreshMs: null },
        NOW,
      ),
    );
    expect(file).toEqual({
      OPENAI_API_KEY: null,
      tokens: {
        id_token: access,
        access_token: access,
        refresh_token: "",
        account_id: "account-1",
      },
      last_refresh: new Date(NOW).toISOString(),
    });
    // And reads back as a sign-in.
    const folder = mkdtempSync(join(dir, "throwaway-"));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "auth.json"), JSON.stringify(file));
    expect(readCodexSignIn({ CODEX_HOME: folder })?.accessToken).toBe(access);
  });
});
