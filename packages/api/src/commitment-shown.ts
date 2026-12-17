import type { JournalCitation, JournalCommitment } from "./schemas";

/**
 * What a commitment shows (ADR 028): the user's own words when they wrote
 * them, else its brief's once written, else the journal's; and always the
 * sentences those words rest on, so a hover, the iPhone or an export never
 * pairs a brief with only the sentence the journal cited. The journal's own
 * sentences join the brief's, so every moment it was said shows.
 */
export function commitmentShown(commitment: JournalCommitment): {
  readonly text: string;
  readonly citations: readonly JournalCitation[];
  /** The brief's words are shown. */
  readonly brief: boolean;
} {
  const brief = commitment.brief;
  if (commitment.edited || brief === null || brief.title === null || brief.citations.length === 0) {
    return { text: commitment.text, citations: commitment.citations, brief: false };
  }
  // A commitment said twice cites both moments: its first stays the one
  // « Ouvrir à » goes to, the brief's lines beside them, in time order.
  const ids = new Set(brief.citations.map((citation) => citation.segmentId));
  const citations = [
    ...brief.citations,
    ...commitment.citations.filter((citation) => !ids.has(citation.segmentId)),
  ].toSorted((a, b) => a.startMs - b.startMs);
  return { text: brief.title, citations, brief: true };
}

/**
 * `value` with every commitment's brief reduced to its title and the
 * sentences it rests on: its context opens only on the user's click in the
 * window (Téo, 2026-12-03), never by default for an agent or the iPhone.
 */
export function withoutBriefContext<T>(value: T): T {
  const strip = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(strip);
    if (typeof node !== "object" || node === null) return node;
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(node)) {
      out[key] =
        key === "brief" && typeof child === "object" && child !== null && "context" in child
          ? { ...child, context: null }
          : strip(child);
    }
    return out;
  };
  return strip(value) as T;
}
