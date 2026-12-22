import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";
import { OpenReply } from "./wire.ts";

// The `engines` answers servers send (ADR 066), golden: one from 0.27's
// server, which names no weight, and one from a server that counts Nemotron
// 1.5 times. A Mac 0.27 reads them all with its own schema, kept here as it
// shipped in desktop-v0.27.0.

const replies = readFileSync(join(import.meta.dirname, "fixtures", "engines-replies.jsonl"), "utf8")
  .trim()
  .split("\n")
  .map((line): unknown => JSON.parse(line));

const Mac027Engines = z.object({
  kind: z.literal("engines"),
  engines: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,63}$/u),
        version: z.string().min(1).max(32),
        modelSha256: z.string().regex(/^[0-9a-f]{64}$/u),
      }),
    )
    .min(1)
    .max(8),
});

it("reads every engines answer, weighted or not, as this Mac and as a Mac 0.27", () => {
  expect(replies).toHaveLength(3);
  for (const reply of replies) {
    expect(OpenReply.safeParse(reply).success).toBe(true);
    expect(Mac027Engines.safeParse(reply).success).toBe(true);
  }
});

it("reads the weight a server gives, and none from a server before", () => {
  const weights = replies.map((reply) => {
    const parsed = OpenReply.parse(reply);
    return parsed.kind === "engines" ? parsed.engines.map(({ weight }) => weight) : null;
  });
  expect(weights).toEqual([[undefined], [undefined, undefined], [1, 1.5]]);
});
