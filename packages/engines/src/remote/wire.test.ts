import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { OpenReply } from "./wire.ts";

// The `engines` answers servers send (ADR 066), golden: two from a server
// before the weight (the Cloud's since 2026-12-17), which names none, and one
// from a server that counts Nemotron 1.5 times. A Mac 0.27 never asks.

const replies = readFileSync(join(import.meta.dirname, "fixtures", "engines-replies.jsonl"), "utf8")
  .trim()
  .split("\n")
  .map((line): unknown => JSON.parse(line));

it("reads every engines answer, weighted or not", () => {
  expect(replies).toHaveLength(3);
  for (const reply of replies) expect(OpenReply.safeParse(reply).success).toBe(true);
});

it("reads the weight a server gives, and none from a server before", () => {
  const weights = replies.map((reply) => {
    const parsed = OpenReply.parse(reply);
    return parsed.kind === "engines" ? parsed.engines.map(({ weight }) => weight) : null;
  });
  expect(weights).toEqual([[undefined], [undefined, undefined], [1, 1.5]]);
});
