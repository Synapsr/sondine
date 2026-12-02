import { scrollBehavior } from "../../lib/scroll-behavior";

// A setting found (Settings' search, « Ce qui sort de ce Mac »): its page
// opens on it. The row comes into view, opens if it folds (the durations),
// and lights up a moment (styles.css, `.setting-found`). The page may still
// be loading: the row is looked for over a few frames, then given up.

/** Frames the row is looked for, about two seconds. */
const TRIES = 120;

/** The page's row for `id`, brought into view and lit; false when it never came. */
export function landOnSetting(id: string, tries = TRIES): Promise<boolean> {
  return new Promise((resolve) => {
    const look = (left: number) => {
      const row = document.querySelector<HTMLElement>(`[data-setting="${CSS.escape(id)}"]`);
      if (row === null) {
        if (left <= 0) resolve(false);
        else requestAnimationFrame(() => look(left - 1));
        return;
      }
      // A folded part (Base UI's Collapsible) opens on the setting.
      const trigger = row.matches("[data-slot=collapsible]")
        ? row.querySelector<HTMLElement>("[data-slot=collapsible-trigger][aria-expanded=false]")
        : null;
      trigger?.click();
      row.scrollIntoView({ block: "center", behavior: scrollBehavior() });
      row.classList.remove("setting-found");
      // Restart the light when the same setting is found twice.
      void row.offsetWidth;
      row.classList.add("setting-found");
      row.addEventListener("animationend", () => row.classList.remove("setting-found"), {
        once: true,
      });
      resolve(true);
    };
    look(tries);
  });
}
