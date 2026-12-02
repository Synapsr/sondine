// A pin on a transcript's sentence and the Context tab that holds its item
// (episode-tabs.tsx): the pin asks, the page opens the tab, then focuses the
// entry once it is there. No imports, so the transcript and the tabs share it.

/** A pin on a sentence asks for its item: the Context tab opens, then the entry gets the focus. */
export const SHOW_CONTEXT = "sondine:show-context";

export function askToShowContext(itemId: number) {
  window.dispatchEvent(new CustomEvent<number>(SHOW_CONTEXT, { detail: itemId }));
}

/**
 * Focuses an element once it is in the page, trying for a few frames: a tab
 * just chosen mounts its panel on the next render.
 */
export function focusWhenMounted(id: string, tries = 10): void {
  const element = document.getElementById(id);
  if (element !== null) {
    element.scrollIntoView({ block: "nearest" });
    element.focus({ preventScroll: true });
    return;
  }
  if (tries > 0) window.requestAnimationFrame(() => focusWhenMounted(id, tries - 1));
}
