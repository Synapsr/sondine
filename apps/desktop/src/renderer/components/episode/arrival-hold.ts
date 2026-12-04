// Arriving at a sentence (a commitment's « Ouvrir à 12:15 », a search hit)
// brings it into view once; what the page lays out afterwards (turns refreshed
// or measured later, rows mounted again) could then push it out of sight, as
// the browser's scroll anchoring keeps nothing whose rows were replaced, nor
// what a screen made shorter (the player coming up) hides. Until the page has
// settled, the sentence is brought back to the middle at each change of size,
// before the change is painted, so nothing visibly jumps. The user scrolling,
// a quiet page, or a few seconds end the hold.

/** Keys that scroll the screen; the user pressing one takes over. */
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/** A page that has not changed size for this long has settled. */
export const QUIET_MS = 1_000;
/** The longest a hold lasts, whatever still moves. */
export const MAX_HOLD_MS = 10_000;

/** The scroll container, as the hold uses it (an HTMLElement in the window). */
export interface HoldContainer extends EventTarget {
  readonly children: ArrayLike<Element>;
}

export interface HoldTarget {
  scrollIntoView(options: ScrollIntoViewOptions): void;
}

interface Observer {
  observe(element: Element): void;
  disconnect(): void;
}

/**
 * Holds `target()` (looked up again at each change: its row may have been
 * mounted again) in the middle of `container`, as `scrollIntoView` puts it,
 * while `observed` (the container and what it holds) changes size. Returns
 * the stop.
 */
export function holdInPlace(
  container: HoldContainer,
  target: () => HoldTarget | undefined,
  {
    observed = Array.from(container.children),
    quietMs = QUIET_MS,
    maxMs = MAX_HOLD_MS,
    observer = (callback: () => void): Observer => new ResizeObserver(callback),
  }: {
    readonly observed?: readonly Element[];
    readonly quietMs?: number;
    readonly maxMs?: number;
    readonly observer?: (callback: () => void) => Observer;
  } = {},
): () => void {
  let stopped = false;
  let quiet: ReturnType<typeof setTimeout> | undefined;

  const resize = observer(() => {
    if (stopped) return;
    // Already in the middle, it does not move; the main scroll is the only one (app-shell).
    target()?.scrollIntoView({ block: "center", behavior: "instant" });
    clearTimeout(quiet);
    quiet = setTimeout(stop, quietMs);
  });
  for (const element of observed) resize.observe(element);

  const scrolled = () => stop();
  const keyed = (event: Event) => {
    if ("key" in event && typeof event.key === "string" && SCROLL_KEYS.has(event.key)) stop();
  };
  // A press on the scrollbar is a press on the container itself.
  const pressed = (event: Event) => {
    if (event.target === container) stop();
  };
  container.addEventListener("wheel", scrolled, { passive: true });
  container.addEventListener("touchmove", scrolled, { passive: true });
  container.addEventListener("keydown", keyed);
  container.addEventListener("pointerdown", pressed);
  quiet = setTimeout(stop, quietMs);
  const longest = setTimeout(stop, maxMs);

  function stop() {
    if (stopped) return;
    stopped = true;
    resize.disconnect();
    clearTimeout(quiet);
    clearTimeout(longest);
    container.removeEventListener("wheel", scrolled);
    container.removeEventListener("touchmove", scrolled);
    container.removeEventListener("keydown", keyed);
    container.removeEventListener("pointerdown", pressed);
  }
  return stop;
}
