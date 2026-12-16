// Annotating a call (ADR 065), what main, core and the window share.

/**
 * Whether the setting shows in Settings. The feature is built in parts, and a
 * release may leave between two of them: it stays hidden until the
 * conversation shows annotations and agents read them.
 */
export const ANNOTATION_SHOWN = false;

/** The annotation key by default: ⌃⌥⌘A, as Raccourcis writes it. */
export const ANNOTATE_DEFAULT_SHORTCUT = "Control+Alt+Mod+A";
