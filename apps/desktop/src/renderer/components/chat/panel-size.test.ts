import { describe, expect, it } from "vitest";
import {
  DEFAULT_SIZE,
  isWide,
  PANEL_DEFAULT_PX,
  PANEL_MIN_PX,
  PANEL_OVER_SCREEN,
  PANEL_WIDE_PX,
  panelBounds,
  parseSize,
  resized,
  SCREEN_MIN_PX,
  shownWidth,
  toggleWide,
} from "./panel-size";

describe("the agent panel's width", () => {
  const beside = { over: false, compactSidebar: false };

  it("leaves the screen its room beside the panel, and the sidebar when over it", () => {
    const wide = panelBounds(1_600, beside);
    expect(wide.min).toBe(PANEL_MIN_PX);
    // 1,600 less the sidebar (240), the screen's minimum (520) and the margins (16).
    expect(wide.max).toBe(824);
    expect(panelBounds(1_000, { over: true, compactSidebar: false }).max).toBe(1_000 - 240 - 16);
    expect(panelBounds(800, { over: true, compactSidebar: true }).max).toBe(800 - 88 - 16);
    // Never under the minimum, however small the window.
    expect(panelBounds(500, beside).max).toBe(PANEL_MIN_PX);
  });

  it("lies over the screen exactly when the screen could not keep its room beside the narrowest panel", () => {
    const limit = Number(/(\d+)px/u.exec(PANEL_OVER_SCREEN)?.[1]);
    // Beside the screen from one pixel more: the narrowest panel leaves it its minimum.
    expect(panelBounds(limit + 1, beside).max).toBe(PANEL_MIN_PX);
    expect(limit + 1 - 240 - PANEL_MIN_PX - 16).toBe(SCREEN_MIN_PX);
  });

  it("follows a drag within the bounds, and leaves the wide view", () => {
    const bounds = panelBounds(1_600, beside);
    expect(resized(500.4, bounds)).toEqual({ width: 500, wide: false });
    expect(resized(100, bounds).width).toBe(PANEL_MIN_PX);
    expect(resized(5_000, bounds).width).toBe(bounds.max);
  });

  it("toggles a wide view and back to the width set by hand", () => {
    const bounds = panelBounds(1_600, beside);
    const hand = { width: 420, wide: false };
    expect(isWide(hand, bounds)).toBe(false);
    const widened = toggleWide(hand, bounds);
    expect(shownWidth(widened, bounds)).toBe(PANEL_WIDE_PX);
    expect(isWide(widened, bounds)).toBe(true);
    expect(toggleWide(widened, bounds)).toEqual(hand);
  });

  it("brings a width dragged as wide back to the default, so the button always changes it", () => {
    const bounds = panelBounds(1_600, beside);
    const dragged = resized(800, bounds);
    expect(isWide(dragged, bounds)).toBe(true);
    expect(toggleWide(dragged, bounds)).toEqual({ width: PANEL_DEFAULT_PX, wide: false });
  });

  it("caps the wide view to a small window", () => {
    const bounds = panelBounds(1_100, beside);
    expect(shownWidth({ width: 400, wide: true }, bounds)).toBe(bounds.max);
    expect(bounds.max).toBeLessThan(PANEL_WIDE_PX);
  });

  it("reads back what it kept, and the default from anything else", () => {
    expect(parseSize(JSON.stringify({ width: 512, wide: true }))).toEqual({
      width: 512,
      wide: true,
    });
    expect(parseSize(null)).toEqual(DEFAULT_SIZE);
    expect(parseSize("{")).toEqual(DEFAULT_SIZE);
    expect(parseSize(JSON.stringify({ width: "large" }))).toEqual(DEFAULT_SIZE);
    expect(parseSize(JSON.stringify({ width: 12 })).width).toBe(PANEL_DEFAULT_PX);
  });
});
