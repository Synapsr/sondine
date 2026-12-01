import type { ChatFocus, ChatToolUse } from "@sondine/api";

// Where a read's « ouvrir » leads (Téo, 2026-12-01: it did nothing on a
// failed read). Only a read that succeeded names a conversation that exists:
// a failed one may carry an id the agent got wrong. And a link to the
// conversation already on screen changes nothing, so it is not offered.

export interface ToolTarget {
  readonly episodeId: number;
  /** The start of the window read, where the conversation opens; null for its start. */
  readonly atMs: number | null;
}

export function toolTarget(tool: ChatToolUse, screenFocus: ChatFocus | null): ToolTarget | null {
  if (tool.state !== "done" || tool.episodeId === null) return null;
  if (screenFocus?.kind === "episode" && screenFocus.episodeId === tool.episodeId) return null;
  return { episodeId: tool.episodeId, atMs: tool.fromMs };
}
