// One frame for every screen (ADR 037): the same width and title, so titles
// line up from one screen to the next.

/** A screen's column inside the card. */
export const screenClassName = "mx-auto flex w-full max-w-[56rem] flex-col gap-l";

/**
 * A screen's title. A description under it sits in a column with `gap-xs`,
 * so the title's descenders never touch it.
 */
export const titleClassName = "font-display font-heavy text-display-m";

/**
 * The card every screen sits on (ADR 037). It clips (its round corners) but
 * never scrolls: `overflow-clip`, not `overflow-hidden`, which can still be
 * scrolled by a script. Something positioned inside the screen, such as an
 * `sr-only` label, takes the card for its containing block and widens its
 * overflow; a long transcript's last turns brought to the middle
 * (`scrollIntoView`) then scrolled the card itself, leaving a blank under the
 * text and `main`'s scrollbar out of sight. Only `main` scrolls.
 */
export const screenCardClassName =
  "relative flex min-h-0 flex-1 flex-col overflow-clip corner-xs bg-cte-canvas ring-[1px] ring-neutral-4";

/** The layer over the screen's card, for hints at its edges. */
export const SCREEN_OVERLAY_ID = "screen-overlay";
