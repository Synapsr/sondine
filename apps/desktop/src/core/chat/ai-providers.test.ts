import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  it("is Claude, then Codex for the journal alone, both confined", () => {
    const providers = aiProviders(config(), { sweep: () => undefined });
    expect(
      providers.map(({ id, name, lab, confined, journalOnly }) => ({
        id,
        name,
        lab,
        confined,
        journalOnly,
      })),
    ).toEqual([
      { id: "claude", name: "Claude", lab: false, confined: true, journalOnly: false },
      { id: "codex", name: "Codex", lab: false, confined: true, journalOnly: true },
    ]);
  });

  it("puts a development build's « Codex (labo) », unconfined, in Codex's place", () => {
    const providers = aiProviders(config({ fake: "/repo/test/fake-claude" }), {
      sweep: () => undefined,
    });
    expect(
      providers.map(({ id, lab, confined, journalOnly }) => ({ id, lab, confined, journalOnly })),
    ).toEqual([
      { id: "claude", lab: false, confined: true, journalOnly: false },
      { id: "codex", lab: true, confined: false, journalOnly: false },
    ]);
    expect(providers[1]?.name).toBe("Codex (labo)");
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

  it("writes the journal with a Codex only once Sondine checked the tools it offers the model, kept by version and metadata (ADR 063)", async () => {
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
        writeFileSync(
          join(dir, "models_cache.json"),
          JSON.stringify({ models: [{ slug: "gpt-test", experimental_supported_tools: tools }] }),
        );
      catalog([]);
      const kept = new Map<string, boolean>();
      let outcome: CodexCheckResult = { ok: false, reason: "unknown-tool", what: "functions.new" };
      const checked: string[] = [];
      const codex = aiProviders(config(), {
        sweep: () => undefined,
        codexChecks: {
          get: (key) => (kept.has(key) ? (kept.get(key) ? "ok" : "refused") : null),
          set: (key, ok) => kept.set(key, ok),
        },
        codex: {
          locate: async () => ({
            executable: launcher,
            env: { PATH: process.env["PATH"] ?? "", CODEX_HOME: dir },
          }),
          check: async (options) => {
            checked.push(options.model);
            return outcome;
          },
        },
      }).find((provider) => provider.id === "codex")!;
      const pass = () =>
        codex.text({ model: "gpt-test", effort: null, workDirectory: dir }).generate({
          id: "journal-1-0",
          system: "Sort.",
          user: "[1] 10:00 P1: bonjour",
          schema: { type: "object" },
          maxOutputTokens: 64,
        });
      // A tool Sondine does not know: refused, and kept so.
      await expect(pass()).rejects.toMatchObject({ reason: "unchecked" });
      await expect(pass()).rejects.toMatchObject({ reason: "unchecked" });
      expect(checked).toHaveLength(1);
      expect([...kept.values()]).toEqual([false]);
      // The model's metadata changed: checked again; this time it holds, and the pass goes on.
      catalog(["clock"]);
      outcome = { ok: true };
      await expect(pass()).rejects.not.toMatchObject({ reason: "unchecked" });
      expect(checked).toHaveLength(2);
      await expect(pass()).rejects.not.toMatchObject({ reason: "unchecked" });
      expect(checked).toHaveLength(2);
      // A check that could not run is never kept: the next pass runs it again.
      catalog(["clock", "other"]);
      outcome = { ok: false, reason: "failed", what: "check" };
      await expect(pass()).rejects.toMatchObject({ reason: "unchecked" });
      await expect(pass()).rejects.toMatchObject({ reason: "unchecked" });
      expect(checked).toHaveLength(4);
      // No catalog for the model: nothing to check against, refused.
      rmSync(join(dir, "models_cache.json"));
      await expect(pass()).rejects.toMatchObject({ reason: "unchecked" });
      expect(checked).toHaveLength(4);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
