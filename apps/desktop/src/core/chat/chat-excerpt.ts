import type { ChatExcerpt, ChatExcerptInput, EpisodeDetail } from "@sondine/api";

// An excerpt an agent's answer names (ADR 027): the agent points at a
// passage, Sondine writes it from the database, word for word. Only an
// episode this discussion read, as it still is: one changed or gone since
// (a passage deleted, the episode erased) shows nothing, so an excerpt never
// keeps a text the user erased. The bounds take the whole sentences they
// touch, in either order; a transcript made again since is the one shown.

export function chatExcerpt(
  input: ChatExcerptInput,
  {
    read,
    detail,
  }: {
    /** Whether this discussion read the episode, as `chatReadEpisode` says. */
    readonly read: (discussionId: number, episodeId: number) => "read" | "changed" | "not-read";
    /** The episode's current detail, null when gone. */
    readonly detail: (episodeId: number) => EpisodeDetail | null;
  },
): ChatExcerpt {
  const status = read(input.discussionId, input.episodeId);
  if (status !== "read") return { found: false, reason: status };
  const found = detail(input.episodeId);
  if (found === null) return { found: false, reason: "changed" };
  const fromMs = Math.min(input.fromMs, input.toMs);
  // Bounds on one instant still name the sentence said then.
  const toMs = Math.max(input.fromMs, input.toMs, fromMs + 1);
  const segments = found.segments.filter(
    (segment) => Math.max(segment.endMs, segment.startMs + 1) > fromMs && segment.startMs < toMs,
  );
  return segments.length === 0
    ? { found: false, reason: "empty" }
    : { found: true, detail: { ...found, segments } };
}
