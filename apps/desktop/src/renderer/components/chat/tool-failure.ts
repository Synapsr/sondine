import type { ChatToolUse } from "@sondine/api";

// How a refused read of the agent shows in « Demander » (ADR 027).

/**
 * A read that went wrong. One the limit refused is expected, not wrong; one
 * refused for its size is advice the agent follows with a shorter window
 * (Téo, 2026-12-23: no red « échec » for it), still explained on a click.
 */
export function isFailure(tool: Pick<ChatToolUse, "state" | "failure">): boolean {
  return tool.state === "failed" && tool.failure !== "outside-limit" && tool.failure !== "too-long";
}

/** A read with a line on why it was refused, on a click. */
export function explains(tool: Pick<ChatToolUse, "state" | "failure">): boolean {
  return tool.state === "failed" && tool.failure !== "outside-limit";
}
