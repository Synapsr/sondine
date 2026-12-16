// Annotating a call (ADR 065), what main, core and the window share.

/** The annotation key by default: ⌃⌥⌘A, as Raccourcis writes it. */
export const ANNOTATE_DEFAULT_SHORTCUT = "Control+Alt+Mod+A";

/** The key held to draw by default: ⇧ alone, either side, as in Hex. */
export const ANNOTATE_DEFAULT_DRAW_KEY = "shift";

/** How far around a keyframe its « said » reaches, on each side: the window's, agents' and exports'. */
export const SAID_AROUND_MS = 2_500;

/** Pauses between an annotation's pieces of film (those from its start): gaps of a second or more. */
export function filmPauses(
  pieces: readonly { readonly startMs: number; readonly durationMs: number }[],
): number {
  let pauses = 0;
  const filmed = pieces.filter((piece) => piece.startMs >= 0);
  for (const [index, piece] of filmed.entries()) {
    const before = filmed[index - 1];
    if (before !== undefined && piece.startMs - (before.startMs + before.durationMs) >= 1_000) {
      pauses += 1;
    }
  }
  return pauses;
}
