import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { z } from "zod";

// Where and how big Sondine's window opens (Téo, 2026-12-02). The window is
// destroyed on close (ADR 003), so without this it came back at 1040 × 720
// each time, under the width where the sidebar folds once the agent panel is
// open. The first time, it opens as large as the screen comfortably allows;
// after that, where and as the user left it, while that still fits a screen.

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

/** The smallest the window may be (the sidebar turns compact below 880 px). */
export const MIN_WINDOW: Size = { width: 720, height: 480 };
/** The size it opened at before, kept as a floor when the screen allows it. */
export const BASE_WINDOW: Size = { width: 1040, height: 720 };
/**
 * Room for everything unfolded: the sidebar (240), the screen with room to
 * spare, the agent panel at its default width (384) and the margins. Larger
 * than this only stretches lines; the user can still make it larger.
 */
export const COMFORTABLE_WINDOW: Size = { width: 1440, height: 900 };
/** Space kept around the window on a screen too small for the comfortable size. */
export const SCREEN_MARGIN_PX = 24;

/** A screen, by the area windows may use (without the menu bar and the Dock). */
export interface Display {
  readonly workArea: Rect;
}

/** What is kept when the window closes. */
export const WindowState = z.object({
  /** Its bounds when neither maximized nor full screen. */
  bounds: z.object({
    x: z.number().int(),
    y: z.number().int(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
  maximized: z.boolean(),
  fullScreen: z.boolean(),
});
export type WindowState = z.infer<typeof WindowState>;

/** How the window opens. */
export interface WindowPlacement {
  readonly bounds: Rect;
  readonly maximized: boolean;
  readonly fullScreen: boolean;
}

const fitAxis = (available: number, comfortable: number, base: number, min: number) => {
  // The comfortable size when it fits with its margins, else what fits, never
  // under the former size unless the screen itself is smaller.
  const room = available - 2 * SCREEN_MARGIN_PX;
  const wanted = Math.max(Math.min(comfortable, room), Math.min(base, available));
  return Math.max(min, Math.min(wanted, available));
};

/** The first opening, or one whose kept place no longer fits: centered on `display`. */
export function initialBounds(display: Display): Rect {
  const area = display.workArea;
  const width = fitAxis(area.width, COMFORTABLE_WINDOW.width, BASE_WINDOW.width, MIN_WINDOW.width);
  const height = fitAxis(
    area.height,
    COMFORTABLE_WINDOW.height,
    BASE_WINDOW.height,
    MIN_WINDOW.height,
  );
  return {
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.round((area.height - height) / 2),
    width,
    height,
  };
}

const overlap = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * The kept bounds, on the screen holding most of them, moved back inside it
 * if they hang over an edge; null when no screen shows them any more or they
 * are larger than that screen (unplugged, resolution changed).
 */
export function restoredBounds(kept: Rect, displays: readonly Display[]): Rect | null {
  let best: Display | null = null;
  let bestOverlap = 0;
  for (const display of displays) {
    const shared = overlap(kept, display.workArea);
    if (shared > bestOverlap) {
      best = display;
      bestOverlap = shared;
    }
  }
  if (best === null) return null;
  const area = best.workArea;
  if (kept.width > area.width || kept.height > area.height) return null;
  if (kept.width < MIN_WINDOW.width || kept.height < MIN_WINDOW.height) return null;
  return {
    x: clamp(kept.x, area.x, area.x + area.width - kept.width),
    y: clamp(kept.y, area.y, area.y + area.height - kept.height),
    width: kept.width,
    height: kept.height,
  };
}

/** How the window opens: as kept when it still fits, else sized for `nearest`. */
export function windowPlacement(
  kept: WindowState | null,
  displays: readonly Display[],
  nearest: Display,
): WindowPlacement {
  const restored = kept === null ? null : restoredBounds(kept.bounds, displays);
  if (kept === null || restored === null)
    return { bounds: initialBounds(nearest), maximized: false, fullScreen: false };
  return { bounds: restored, maximized: kept.maximized, fullScreen: kept.fullScreen };
}

/** The kept state, or null when there is none or it cannot be read. */
export function readWindowState(path: string): WindowState | null {
  try {
    const parsed = WindowState.safeParse(JSON.parse(readFileSync(path, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Keeps the state; a failed write only forgets it. */
export function writeWindowState(path: string, state: WindowState): void {
  const temp = `${path}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
    renameSync(temp, path);
  } catch {
    // The next opening falls back to the computed size.
  }
}
