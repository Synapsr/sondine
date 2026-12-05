import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { CoreConfigShape } from "../config";
import { aiProviders } from "./ai-providers";

// The providers core drives (ADR 063), as one list: Claude confined, a
// development build's fakes not. Nothing is started here.

const config = (options: { blocked?: "development" | null; fake?: string | null } = {}) =>
  ({
    updates: { blocked: options.blocked ?? null, testFeed: null },
    devFakeCodex: options.fake ?? null,
  }) as unknown as CoreConfigShape;

describe("the AI providers core drives", () => {
  it("is Claude, then Codex for the journal alone, both confined, in a development build", () => {
    const providers = aiProviders(config(), { sweep: () => undefined, packaged: false });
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

  it("offers no Codex in a published build until Sondine checks each version's tools on the Mac (ADR 063)", () => {
    const providers = aiProviders(config(), { sweep: () => undefined, packaged: true });
    expect(providers.map(({ id }) => id)).toEqual(["claude"]);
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
        packaged: false,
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
});
