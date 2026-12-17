import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { CoreConfigShape } from "../config";
import type { CodexCheckResult } from "@sondine/engines";
import { aiProviders } from "./ai-providers";

// The providers core drives (ADR 063), as one list: Claude confined, a
// development build's fakes not. Nothing is started here.

const config = (options: { blocked?: "development" | null; fake?: string | null } = {}) =>
  ({
    updates: { blocked: options.blocked ?? null, testFeed: null },
    devFakeCodex: options.fake ?? null,
  }) as unknown as CoreConfigShape;

describe("the AI providers core drives", () => {
  it("is Claude, Codex, then Antigravity for the journal alone, all confined", () => {
    const providers = aiProviders(config(), { sweep: () => undefined });
    expect(
      providers.map(({ id, name, lab, confined }) => ({
        id,
        name,
        lab,
        confined,
      })),
    ).toEqual([
      { id: "claude", name: "Claude", lab: false, confined: true },
      { id: "codex", name: "Codex", lab: false, confined: true },
      { id: "antigravity", name: "Antigravity", lab: false, confined: true },
    ]);
  });

  it("puts a development build's « Codex (labo) », unconfined, in Codex's place", () => {
    const providers = aiProviders(config({ fake: "/repo/test/fake-claude" }), {
      sweep: () => undefined,
    });
    expect(providers.map(({ id, lab, confined }) => ({ id, lab, confined }))).toEqual([
      { id: "claude", lab: false, confined: true },
      { id: "antigravity", lab: false, confined: true },
      { id: "codex", lab: true, confined: false },
    ]);
    expect(providers[2]?.name).toBe("Codex (labo)");
  });

  it("sweeps a crashed core's confined folders at the core's start, once per list made", () => {
    let swept = 0;
    aiProviders(config(), { sweep: () => (swept += 1) });
    expect(swept).toBe(1);
  });

  it("writes no journal with a Codex older than the one measured: its version checked before every pass", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sondine-ai-providers-test-"));
    try {
      const fake = resolve(
        import.meta.dirname,
        "../../../../../packages/engines/test/fake-codex.ts",
      );
      const launcher = join(dir, "codex");
      writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
      chmodSync(launcher, 0o755);
      const record = join(dir, "record.jsonl");
      const codex = aiProviders(config(), {
        sweep: () => undefined,
        codex: {
          locate: async () => ({
            executable: launcher,
            env: {
              PATH: process.env["PATH"] ?? "",
              FAKE_CODEX_MODE: "old",
              FAKE_CODEX_RECORD: record,
            },
          }),
        },
      }).find((provider) => provider.id === "codex")!;
      const engine = codex.text({ model: "gpt-test", effort: null, workDirectory: dir });
      await expect(
        engine.generate({
          id: "journal-1-0",
          system: "Sort.",
          user: "[1] 10:00 P1: bonjour",
          schema: { type: "object" },
          maxOutputTokens: 64,
        }),
      ).rejects.toMatchObject({ code: "load_failed", reason: "unsupported" });
      // Asked its version alone: never started for the request.
      expect(readFileSync(record, "utf8").trim().split("\n")).toEqual([
        JSON.stringify({ method: "--version", params: null }),
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes no journal with an agy older than the one measured: its version checked before every pass", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sondine-ai-providers-agy-"));
    try {
      const fake = resolve(import.meta.dirname, "../../../../../packages/engines/test/fake-agy.ts");
      const launcher = join(dir, "agy");
      writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
      chmodSync(launcher, 0o755);
      const record = join(dir, "record.json");
      const antigravity = aiProviders(config(), {
        sweep: () => undefined,
        antigravity: {
          locate: async () => ({
            executable: launcher,
            env: {
              PATH: process.env["PATH"] ?? "",
              FAKE_AGY_VERSION: "1.5.10",
              FAKE_AGY_RECORD: record,
            },
          }),
        },
      }).find((provider) => provider.id === "antigravity")!;
      const engine = antigravity.text({ model: "gemini-test", effort: null, workDirectory: dir });
      await expect(
        engine.generate({
          id: "journal-1-0",
          system: "Sort.",
          user: "[1] 10:00 P1: bonjour",
          schema: { type: "object" },
          maxOutputTokens: 64,
        }),
      ).rejects.toMatchObject({ code: "load_failed", reason: "unsupported" });
      // Never started for the request: nothing read the message.
      expect(existsSync(record)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("starts Antigravity's gates as each use needs: no generation for detection, `finish` and `manage_task` for the journal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sondine-ai-providers-gates-"));
    try {
      const fake = resolve(import.meta.dirname, "../../../../../packages/engines/test/fake-agy.ts");
      const launcher = join(dir, "agy");
      writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
      chmodSync(launcher, 0o755);
      const asked: { tools: string[]; generation: boolean | undefined }[] = [];
      const antigravity = aiProviders(config(), {
        sweep: () => undefined,
        antigravity: {
          locate: async () => ({
            executable: launcher,
            env: { PATH: process.env["PATH"] ?? "", HOME: dir },
          }),
          confine: {
            parent: dir,
            startGate: async (options) => {
              asked.push({
                tools: [...options.allowedTools].sort(),
                generation: options.generation,
              });
              throw new Error("no gate in this test");
            },
          },
        },
      }).find((provider) => provider.id === "antigravity")!;
      await expect(
        antigravity.chat({ log: () => undefined, detectDirectory: dir }).detect(),
      ).rejects.toThrow("no gate in this test");
      await expect(
        antigravity.text({ model: "gemini-test", effort: null, workDirectory: dir }).generate({
          id: "journal-1-0",
          system: "Sort.",
          user: "[1] 10:00 P1: bonjour",
          schema: { type: "object" },
          maxOutputTokens: 64,
        }),
      ).rejects.toThrow("no gate in this test");
      expect(asked).toEqual([
        { tools: [], generation: false },
        { tools: ["finish", "manage_task"], generation: undefined },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes the journal with a Codex only once Sondine checked the tools it offers the model, in the catalog fetched confined (ADR 063)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sondine-ai-providers-check-"));
    try {
      const fake = resolve(
        import.meta.dirname,
        "../../../../../packages/engines/test/fake-codex.ts",
      );
      const launcher = join(dir, "codex");
      writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
      chmodSync(launcher, 0o755);
      const catalog = (tools: string[]) =>
        JSON.stringify({ models: [{ slug: "gpt-test", experimental_supported_tools: tools }] });
      /** What the fake fetches at `model/list`, and what a pass gets. */
      const served = { live: catalog([]), pass: catalog([]) };
      const kept = new Map<string, boolean>();
      const noted: boolean[] = [];
      let outcome: CodexCheckResult = { ok: false, reason: "unknown-tool", what: "functions.new" };
      const checked: string[] = [];
      let signIns = 0;
      let runs = 0;
      const codex = aiProviders(config(), {
        sweep: () => undefined,
        codexChecks: {
          get: (key) => (kept.has(key) ? (kept.get(key) ? "ok" : "refused") : null),
          set: (key, ok) => kept.set(key, ok),
          noted: (_version, ok) => noted.push(ok),
        },
        codex: {
          // Every start, the catalog's as the pass's, through the journal's confinement:
          // its sign-in read under its rule, a throwaway CODEX_HOME of its own.
          confine: {
            signIn: async () => {
              signIns += 1;
              return {
                accessToken: "synthetic",
                accountId: "a",
                expiresAtMs: null,
                lastRefreshMs: null,
              };
            },
            parent: dir,
            confinement: () => (command) => {
              runs += 1;
              const home = mkdtempSync(join(dir, "home-"));
              return {
                executable: command.executable,
                args: command.args,
                env: {
                  ...command.env,
                  CODEX_HOME: home,
                  FAKE_CODEX_CATALOG: served.live,
                  FAKE_CODEX_PASS_CATALOG: served.pass,
                },
                cwd: home,
              };
            },
          },
          locate: async () => ({
            executable: launcher,
            env: { PATH: process.env["PATH"] ?? "" },
          }),
          check: async (options) => {
            checked.push(JSON.stringify(options.models));
            return outcome;
          },
        },
      }).find((provider) => provider.id === "codex")!;
      const pass = () =>
        codex.text({ model: "gpt-test", effort: null, workDirectory: dir }).generate({
          id: "journal-1-0",
          system: "Sort.",
          user: "[1] 10:00 P1: bonjour",
          schema: { type: "object", properties: { count: { type: "integer" } } },
          maxOutputTokens: 64,
        });
      // A tool Sondine does not know: refused, kept so, and said.
      await expect(pass()).rejects.toMatchObject({ reason: "unchecked" });
      await expect(pass()).rejects.toMatchObject({ reason: "unchecked" });
      expect(checked).toHaveLength(1);
      expect([...kept.values()]).toEqual([false]);
      expect(noted).toEqual([false, false]);
      // The catalog was fetched confined, its sign-in read under the journal's rule.
      expect(signIns).toBe(2);
      expect(runs).toBe(2);
      // The live catalog changed: checked again; it holds, and the pass is written.
      served.live = catalog(["clock"]);
      served.pass = served.live;
      outcome = { ok: true };
      await pass();
      expect(checked).toHaveLength(2);
      expect(noted.at(-1)).toBe(true);
      await pass();
      expect(checked).toHaveLength(2);
      // A pass that got another catalog than the one checked: checked before the next pass.
      served.pass = catalog(["clock", "send_message_to_user_async"]);
      await pass();
      expect(checked).toHaveLength(2);
      served.pass = served.live;
      await pass();
      expect(checked).toHaveLength(3);
      expect(checked.at(-1)).toContain("send_message_to_user_async");
      // A check that could not run is never kept: the next pass runs it again.
      served.live = catalog(["other"]);
      served.pass = served.live;
      outcome = { ok: false, reason: "failed", what: "check" };
      await expect(pass()).rejects.toMatchObject({ reason: "unchecked" });
      await expect(pass()).rejects.toMatchObject({ reason: "unchecked" });
      expect(checked).toHaveLength(5);
      // No entry for the model in the live catalog: refused, nothing to check against.
      served.live = JSON.stringify({ models: [{ slug: "another" }] });
      await expect(pass()).rejects.toMatchObject({ reason: "unchecked" });
      expect(checked).toHaveLength(5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("opens « Demander » with Codex only once Sondine checked its tools as a session offers them, kept apart from the journal's (ADR 063)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sondine-ai-providers-ask-"));
    try {
      const fake = resolve(
        import.meta.dirname,
        "../../../../../packages/engines/test/fake-codex.ts",
      );
      const launcher = join(dir, "codex");
      writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
      chmodSync(launcher, 0o755);
      const kept = new Map<string, boolean>();
      let outcome: CodexCheckResult = { ok: false, reason: "unknown-tool", what: "functions.new" };
      let asked = 0;
      const confinement =
        () =>
        (command: {
          executable: string;
          args: readonly string[];
          env: Readonly<Record<string, string>>;
        }) => {
          const home = mkdtempSync(join(dir, "home-"));
          return {
            executable: command.executable,
            args: command.args,
            env: {
              ...command.env,
              CODEX_HOME: home,
              FAKE_CODEX_CATALOG: JSON.stringify({ models: [{ slug: "gpt-test" }] }),
            },
            cwd: home,
          };
        };
      const codex = aiProviders(config(), {
        sweep: () => undefined,
        codexChecks: {
          get: (key) => (kept.has(key) ? (kept.get(key) ? "ok" : "refused") : null),
          set: (key, ok) => kept.set(key, ok),
          noted: () => undefined,
        },
        codex: {
          confine: {
            signIn: async () => ({
              accessToken: "synthetic",
              accountId: "a",
              expiresAtMs: null,
              lastRefreshMs: null,
            }),
            parent: dir,
            confinement,
          },
          locate: async () => ({ executable: launcher, env: { PATH: process.env["PATH"] ?? "" } }),
          checkAsk: async () => {
            asked += 1;
            return outcome;
          },
        },
      }).find((provider) => provider.id === "codex")!;
      const provider = codex.chat({
        log: () => undefined,
        detectDirectory: dir,
        endpoint: {
          endpointPort: () => null,
          holdEndpoint: () => ({ started: () => undefined, release: () => undefined }),
        },
      });
      const session = async () => {
        const events: { type: string; failure?: { message: string } }[] = [];
        const opened = provider.open(
          {
            model: "gpt-test",
            effort: null,
            instructions: "Answer.",
            tools: null,
            workingDirectory: dir,
          },
          (event) => events.push(event),
        );
        opened.send("Dis ok");
        const deadline = Date.now() + 10_000;
        while (!events.some((event) => event.type !== "text")) {
          if (Date.now() > deadline) throw new Error("no end");
          await new Promise((wait) => setTimeout(wait, 20));
        }
        await opened.close();
        return events;
      };
      // A tool Sondine does not know: the session never opens, and says why.
      expect(await session()).toMatchObject([
        {
          type: "failed",
          failure: {
            message: "Codex offers tools Sondine does not know: « Demander » stays closed.",
          },
        },
      ]);
      expect(asked).toBe(1);
      expect([...kept.keys()].every((key) => key.startsWith("ask|"))).toBe(true);
      // Kept: not checked again.
      await session();
      expect(asked).toBe(1);
      // Checked and held for another model's metadata: the session answers.
      kept.clear();
      outcome = { ok: true };
      expect((await session()).at(-1)).toEqual({ type: "turn-ended", reason: "complete" });
      expect(asked).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
