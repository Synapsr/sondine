import { scrollBehavior } from "../../lib/scroll-behavior";

// A setting found (Settings' search, « Ce qui sort de ce Mac »): its page
// opens on it. The row comes into view, opens if it folds (the durations),
// and lights up a moment (styles.css, `.setting-found`). The page may still
// be loading: the row is looked for over a few frames, then given up. A
// setting shown only once another is on (Tailscale under the iPhone's sync)
// leads to that one instead, which lights up: nothing is turned on for the
// person. Leaving the page stops the search (`signal`).

/** Frames the row is looked for, about two seconds. */
const TRIES = 120;
/** Frames the row is still awaited once its prerequisite shows, about half a second. */
const PATIENCE = 30;

const rowOf = (id: string) =>
  document.querySelector<HTMLElement>(`[data-setting="${CSS.escape(id)}"]`);

/**
 * The page's row for `id`, brought into view and lit, or else the row of
 * `orElse` (the setting it needs). Resolves the id lit, or null when none came
 * or the search was stopped.
 */
export function landOnSetting(
  id: string,
  {
    orElse,
    signal,
    tries = TRIES,
  }: { orElse?: string | undefined; signal?: AbortSignal; tries?: number } = {},
): Promise<string | null> {
  return new Promise((resolve) => {
    let frame = 0;
    signal?.addEventListener(
      "abort",
      () => {
        cancelAnimationFrame(frame);
        resolve(null);
      },
      { once: true },
    );
    const look = (left: number, patience: number) => {
      if (signal?.aborted === true) return;
      const row = rowOf(id);
      if (row !== null) {
        light(row);
        resolve(id);
        return;
      }
      const needed = orElse === undefined ? null : rowOf(orElse);
      if (needed !== null && orElse !== undefined && patience <= 0) {
        light(needed);
        resolve(orElse);
      } else if (left <= 0) {
        resolve(null);
      } else {
        frame = requestAnimationFrame(() =>
          look(left - 1, needed === null ? patience : patience - 1),
        );
      }
    };
    look(tries, PATIENCE);
  });
}

function light(row: HTMLElement) {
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
}
