import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BASE_WINDOW,
  COMFORTABLE_WINDOW,
  type Display,
  initialBounds,
  MIN_WINDOW,
  readWindowState,
  restoredBounds,
  SCREEN_MARGIN_PX,
  windowPlacement,
  type WindowState,
  writeWindowState,
} from "./window-bounds";

// Work areas as macOS gives them: the menu bar (and here no Dock) taken off.
const screenOf = (x: number, y: number, width: number, height: number): Display => ({
  workArea: { x, y, width, height },
});
const air13 = screenOf(0, 37, 1470, 919);
const studio27 = screenOf(0, 25, 2560, 1415);
const fullHd = screenOf(0, 25, 1920, 1055);
const tiny = screenOf(0, 25, 1024, 743);
const tooSmall = screenOf(0, 25, 640, 400);
/** An external screen to the right of the Air. */
const rightOfAir = screenOf(1470, 0, 1920, 1080);

const kept = (x: number, y: number, width: number, height: number): WindowState => ({
  bounds: { x, y, width, height },
  maximized: false,
  fullScreen: false,
});

describe("the first opening", () => {
  it("is the comfortable size, centered, on a large screen", () => {
    expect(initialBounds(studio27)).toEqual({
      x: (2560 - 1440) / 2,
      y: 25 + Math.round((1415 - 900) / 2),
      ...COMFORTABLE_WINDOW,
    });
    expect(initialBounds(fullHd)).toMatchObject(COMFORTABLE_WINDOW);
  });

  it("takes what fits with a margin on a MacBook Air 13 inch", () => {
    const bounds = initialBounds(air13);
    expect(bounds.width).toBe(1470 - 2 * SCREEN_MARGIN_PX);
    expect(bounds.height).toBe(919 - 2 * SCREEN_MARGIN_PX);
    expect(bounds.x).toBe(SCREEN_MARGIN_PX);
    expect(bounds.y).toBe(37 + SCREEN_MARGIN_PX);
    // Wide enough for the sidebar, the screen and the agent panel side by side (1,160 px).
    expect(bounds.width).toBeGreaterThanOrEqual(1160);
  });

  it("keeps the former size when the screen allows it, without its margins", () => {
    expect(initialBounds(tiny)).toEqual({
      x: 0,
      y: 25 + Math.round((743 - BASE_WINDOW.height) / 2),
      width: 1024,
      height: BASE_WINDOW.height,
    });
  });

  it("never goes under the window's minimum", () => {
    expect(initialBounds(tooSmall)).toMatchObject(MIN_WINDOW);
  });

  it("opens on the screen it is given, at its offset", () => {
    const bounds = initialBounds(rightOfAir);
    expect(bounds.x).toBe(1470 + (1920 - 1440) / 2);
    expect(bounds.y).toBe(Math.round((1080 - 900) / 2));
  });
});

describe("a kept place", () => {
  it("comes back as it was when it still fits", () => {
    expect(restoredBounds(kept(200, 100, 1100, 760).bounds, [air13])).toEqual({
      x: 200,
      y: 100,
      width: 1100,
      height: 760,
    });
  });

  it("comes back on the external screen it was on", () => {
    expect(restoredBounds(kept(1600, 50, 1500, 900).bounds, [air13, rightOfAir])).toEqual({
      x: 1600,
      y: 50,
      width: 1500,
      height: 900,
    });
  });

  it("moves back inside the screen holding most of it when it hangs over an edge", () => {
    expect(restoredBounds(kept(-300, 0, 1000, 700).bounds, [air13])).toEqual({
      x: 0,
      y: 37,
      width: 1000,
      height: 700,
    });
    expect(restoredBounds(kept(1000, 600, 1000, 700).bounds, [air13])).toEqual({
      x: 470,
      y: 256,
      width: 1000,
      height: 700,
    });
  });

  it("is dropped when its screen was unplugged", () => {
    expect(restoredBounds(kept(1600, 50, 1500, 900).bounds, [air13])).toBeNull();
    expect(restoredBounds(kept(-5000, -5000, 1000, 700).bounds, [air13, rightOfAir])).toBeNull();
  });

  it("is dropped when it is larger than its screen now (resolution changed)", () => {
    expect(restoredBounds(kept(0, 25, 1800, 1000).bounds, [air13])).toBeNull();
  });

  it("is dropped when it is under the window's minimum", () => {
    expect(restoredBounds(kept(0, 40, 400, 300).bounds, [air13])).toBeNull();
  });
});

describe("the placement", () => {
  it("computes the size when nothing is kept", () => {
    expect(windowPlacement(null, [studio27], studio27)).toEqual({
      bounds: initialBounds(studio27),
      maximized: false,
      fullScreen: false,
    });
  });

  it("brings back maximized and full screen with a place that fits", () => {
    const state = { ...kept(100, 100, 1200, 800), maximized: true, fullScreen: true };
    expect(windowPlacement(state, [air13], air13)).toEqual({
      bounds: state.bounds,
      maximized: true,
      fullScreen: true,
    });
  });

  it("falls back to the computed size, on the nearest screen, when the kept one is gone", () => {
    const state = { ...kept(1600, 50, 1500, 900), fullScreen: true };
    expect(windowPlacement(state, [air13], air13)).toEqual({
      bounds: initialBounds(air13),
      maximized: false,
      fullScreen: false,
    });
  });
});

describe("the kept file", () => {
  let folder: string | null = null;
  afterEach(() => {
    if (folder !== null) rmSync(folder, { recursive: true, force: true });
    folder = null;
  });
  const path = () => {
    folder = mkdtempSync(join(tmpdir(), "sondine-window-"));
    return join(folder, "window-state.json");
  };

  it("reads back what was written", () => {
    const file = path();
    const state = { ...kept(10, 20, 1200, 800), maximized: true };
    writeWindowState(file, state);
    expect(readWindowState(file)).toEqual(state);
  });

  it("reads nothing from a missing, broken or foreign file", () => {
    const file = path();
    expect(readWindowState(file)).toBeNull();
    writeFileSync(file, "{");
    expect(readWindowState(file)).toBeNull();
    writeFileSync(file, JSON.stringify({ bounds: { x: 0, y: 0, width: -1, height: 2 } }));
    expect(readWindowState(file)).toBeNull();
  });

  it("forgets quietly when it cannot write", () => {
    expect(() =>
      writeWindowState("/nonexistent-folder/window-state.json", kept(0, 0, 800, 600)),
    ).not.toThrow();
  });
});
