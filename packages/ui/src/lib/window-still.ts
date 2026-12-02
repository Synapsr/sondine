/**
 * Marks the root `data-still` while the window is hidden or not in front, so
 * the accents and demos stop turning (theme.css, ADR 057): Sondine runs all
 * day, and a window behind others costs nothing. Returns the cleanup.
 */
export function watchWindowStill(
  root: HTMLElement = document.documentElement,
  view: Window = window,
): () => void {
  const update = () => {
    const still = view.document.visibilityState === "hidden" || !view.document.hasFocus();
    if (still) root.setAttribute("data-still", "");
    else root.removeAttribute("data-still");
  };
  update();
  view.addEventListener("focus", update);
  view.addEventListener("blur", update);
  view.document.addEventListener("visibilitychange", update);
  return () => {
    view.removeEventListener("focus", update);
    view.removeEventListener("blur", update);
    view.document.removeEventListener("visibilitychange", update);
    root.removeAttribute("data-still");
  };
}
