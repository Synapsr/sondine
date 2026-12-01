import { flushSync } from "react-dom";

export type StepDirection = "forward" | "back";

/**
 * Runs a welcome step or sub-screen change inside a directional View Transition
 * (`step-forward` / `step-back`), falling back to an immediate update under
 * reduced motion, while the window is hidden, or where View Transitions are
 * absent (tests). Resolves once the transition finishes so follow-up cache
 * writes never trigger a React render mid-flight.
 */
export function startWelcomeTransition(
  direction: StepDirection,
  update: () => void,
): Promise<void> {
  const reduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const hidden = typeof document !== "undefined" && document.hidden;
  if (
    reduced ||
    hidden ||
    typeof document === "undefined" ||
    typeof document.startViewTransition !== "function"
  ) {
    update();
    return Promise.resolve();
  }
  const transition = document.startViewTransition({
    update: () => flushSync(update),
    types: [direction === "forward" ? "step-forward" : "step-back"],
  });
  return transition.finished.catch(() => undefined);
}
