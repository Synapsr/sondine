// Annotating a call (ADR 065), what main, core and the window share.

/** The annotation key by default: ⌃⌥⌘A, as Raccourcis writes it. */
export const ANNOTATE_DEFAULT_SHORTCUT = "Control+Alt+Mod+A";

/** The key held to draw by default: ⌃ alone, either side (Téo's choice over Hex's ⇧, ADR 065). */
export const ANNOTATE_DEFAULT_DRAW_KEY = "control";

/**
 * Whether Settings says Screen Recording is missing: once the switch was
 * refused for it, or while it is on and the grant was withdrawn since. Nothing
 * else tells: no capture shows anywhere (ADR 065), and one without the grant
 * films nothing and leaves no annotation.
 */
export function screenRefused(
  status: { readonly enabled: boolean; readonly screen: string } | undefined,
  justAsked: boolean,
): boolean {
  return status !== undefined && status.screen === "refused" && (status.enabled || justAsked);
}

/** How far around a keyframe its « said » reaches, on each side: the window's, agents' and exports'. */
export const SAID_AROUND_MS = 2_500;
