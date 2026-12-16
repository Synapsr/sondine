import { describe, expect, it } from "vitest";
import { zoomScrollMeets } from "./zoom-scroll";

describe("Zoom's scroll gesture beside the draw key (ADR 065)", () => {
  it("meets the draw key when its modifiers are the key's", () => {
    // ⌃ (262144), macOS's default for the gesture.
    expect(zoomScrollMeets("control", "1", "262144")).toBe(true);
    expect(zoomScrollMeets("left-control", "1", "262144")).toBe(true);
    // ⌃⌥ for Zoom, ⌃ alone to draw: a scroll with ⌃ alone does not zoom.
    expect(zoomScrollMeets("control", "1", String(262144 + 524288))).toBe(false);
    expect(zoomScrollMeets("control+option", "1", String(262144 + 524288))).toBe(true);
    // Off, or never set.
    expect(zoomScrollMeets("control", "0", "262144")).toBe(false);
    expect(zoomScrollMeets("control", null, null)).toBe(false);
    // On, its modifiers never written: macOS's default, ⌃.
    expect(zoomScrollMeets("control", "1", null)).toBe(true);
    expect(zoomScrollMeets("shift", "1", null)).toBe(false);
    expect(zoomScrollMeets("shift", "1", "262144")).toBe(false);
  });
});
