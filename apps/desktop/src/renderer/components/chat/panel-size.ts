import { useCallback, useEffect, useState } from "react";

// The agent panel's width (Téo, 2026-12-01): dragged by its edge, or one
// click for a wide view to read a long answer. Both stay within what the
// window leaves the screen beside it, and are kept for the next launch.

/** The width it opens at: 24rem. */
export const PANEL_DEFAULT_PX = 384;
/** Narrower, the composer's controls no longer fit on a line. */
export const PANEL_MIN_PX = 320;
/** The wide view: about 75 characters a line, comfortable to read. */
export const PANEL_WIDE_PX = 720;
/** What the screen keeps beside the panel when the panel does not cover it. */
export const SCREEN_MIN_PX = 520;
/** The sidebar, wide and compact (app-sidebar.tsx), and the 8 pt margins. */
const SIDEBAR_PX = 240;
const COMPACT_SIDEBAR_PX = 88;
const MARGINS_PX = 16;
/** One arrow key's step on the handle. */
export const KEY_STEP_PX = 16;

const STORAGE_KEY = "sondine.agent-panel";

export interface PanelSize {
  /** The width set by hand (dragged, or by the keyboard). */
  readonly width: number;
  /** The wide view, over the width set by hand. */
  readonly wide: boolean;
}

export const DEFAULT_SIZE: PanelSize = { width: PANEL_DEFAULT_PX, wide: false };

export interface PanelBounds {
  readonly min: number;
  readonly max: number;
}

/**
 * How wide the panel may be in a window this wide. Beside the screen it
 * leaves the screen `SCREEN_MIN_PX`; in a narrow window, where it lies over
 * the screen, it leaves the compact sidebar visible.
 */
export function panelBounds(windowWidth: number, narrow: boolean): PanelBounds {
  const room = narrow
    ? windowWidth - COMPACT_SIDEBAR_PX - MARGINS_PX
    : windowWidth - SIDEBAR_PX - SCREEN_MIN_PX - MARGINS_PX;
  return { min: PANEL_MIN_PX, max: Math.max(PANEL_MIN_PX, Math.floor(room)) };
}

export const clampWidth = (width: number, bounds: PanelBounds): number =>
  Math.min(bounds.max, Math.max(bounds.min, Math.round(width)));

/** The width on screen: the wide view's, or the one set by hand, within the bounds. */
export function shownWidth(size: PanelSize, bounds: PanelBounds): number {
  return clampWidth(size.wide ? Math.max(size.width, PANEL_WIDE_PX) : size.width, bounds);
}

/** Whether the panel reads as wide: the wide view, or a width set as wide by hand. */
export function isWide(size: PanelSize, bounds: PanelBounds): boolean {
  return size.wide || shownWidth(size, bounds) >= clampWidth(PANEL_WIDE_PX, bounds);
}

/**
 * The wide view's button: to the wide view, and back. A width dragged as
 * wide comes back to the default one, so the button always changes something.
 */
export function toggleWide(size: PanelSize, bounds: PanelBounds): PanelSize {
  if (!isWide(size, bounds)) return { ...size, wide: true };
  const draggedWide = clampWidth(size.width, bounds) >= clampWidth(PANEL_WIDE_PX, bounds);
  return { width: draggedWide ? PANEL_DEFAULT_PX : size.width, wide: false };
}

/** A width set by hand leaves the wide view. */
export const resized = (width: number, bounds: PanelBounds): PanelSize => ({
  width: clampWidth(width, bounds),
  wide: false,
});

/** The stored size; anything else (absent, damaged) is the default. */
export function parseSize(stored: string | null): PanelSize {
  if (stored === null) return DEFAULT_SIZE;
  try {
    const value: unknown = JSON.parse(stored);
    if (typeof value !== "object" || value === null) return DEFAULT_SIZE;
    const { width, wide } = value as Record<string, unknown>;
    return {
      width:
        typeof width === "number" && Number.isFinite(width) && width >= PANEL_MIN_PX
          ? Math.round(width)
          : PANEL_DEFAULT_PX,
      wide: wide === true,
    };
  } catch {
    return DEFAULT_SIZE;
  }
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function useWindowWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const update = () => setWidth(window.innerWidth);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return width;
}

/** The panel's size, its bounds in this window, and how to change it (kept for next time). */
export function usePanelSize(narrow: boolean) {
  const [size, setSize] = useState<PanelSize>(() =>
    parseSize(storage()?.getItem(STORAGE_KEY) ?? null),
  );
  const bounds = panelBounds(useWindowWidth(), narrow);
  const save = useCallback((next: PanelSize) => {
    setSize(next);
    try {
      storage()?.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // A full or refused storage only forgets the width.
    }
  }, []);
  return {
    size,
    bounds,
    width: shownWidth(size, bounds),
    wide: isWide(size, bounds),
    /** While dragging: shown, kept when the drag ends (`save`). */
    preview: setSize,
    save,
  };
}
