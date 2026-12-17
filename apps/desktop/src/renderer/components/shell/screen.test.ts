import { describe, expect, it } from "vitest";
import { screenCardClassName } from "./screen";

// The screen's card clips without being a scroll container: a script bringing
// a long transcript's last turns to the middle (`scrollIntoView`) scrolls
// `main` only, never the card under it (Téo, 0.19.0: a blank under the text,
// the scrollbar gone). `pnpm --filter @sondine/desktop ux:long-scroll`
// measures it in the window.

describe("the screen's card", () => {
  const classes = screenCardClassName.split(" ");

  it("clips its content without being scrollable", () => {
    expect(classes).toContain("overflow-clip");
    for (const scrollable of ["overflow-hidden", "overflow-auto", "overflow-scroll"]) {
      expect(classes).not.toContain(scrollable);
    }
    expect(classes.some((name) => /^overflow-[xy]-/.test(name))).toBe(false);
  });
});
