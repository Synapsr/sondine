/** Where a screen's scroll stands: what `scrollTop`, `scrollHeight` and `clientHeight` say. */
export interface ScrollPlace {
  readonly top: number;
  readonly height: number;
  readonly view: number;
}

/** Live text stops following once its end is this far below the view (live-text.tsx's margin). */
export const LIVE_FOLLOW_PX = 96;

/**
 * Which of the two jumps help (Téo, 2026-12-23: « pour remonter rapidement
 * tout en haut »): one only when more than a screen lies between the view and
 * that end, so a short page shows neither and an end in reach shows nothing.
 * While live text follows what is said, the way down shows as soon as the view
 * leaves the end, which ends the following (it is « Revenir au direct »).
 */
export function endsShown(
  place: ScrollPlace,
  live: boolean,
): { readonly up: boolean; readonly down: boolean } {
  const below = place.height - place.top - place.view;
  return {
    up: place.top > place.view,
    down: below > (live ? LIVE_FOLLOW_PX : place.view),
  };
}
