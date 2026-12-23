import { describe, expect, it } from "vitest";
import { endsShown, LIVE_FOLLOW_PX } from "./scroll-ends-view";

describe("endsShown", () => {
  it("shows neither on a page shorter than two screens", () => {
    expect(endsShown({ top: 0, height: 1500, view: 800 }, false)).toEqual({
      up: false,
      down: false,
    });
    expect(endsShown({ top: 700, height: 1500, view: 800 }, false)).toEqual({
      up: false,
      down: false,
    });
  });

  it("shows the way down at the top of a long page, the way up at its end", () => {
    expect(endsShown({ top: 0, height: 8000, view: 800 }, false)).toEqual({
      up: false,
      down: true,
    });
    expect(endsShown({ top: 7200, height: 8000, view: 800 }, false)).toEqual({
      up: true,
      down: false,
    });
    expect(endsShown({ top: 4000, height: 8000, view: 800 }, false)).toEqual({
      up: true,
      down: true,
    });
  });

  it("offers the way back to live text as soon as the view leaves its end", () => {
    const top = 8000 - 800 - LIVE_FOLLOW_PX - 1;
    expect(endsShown({ top, height: 8000, view: 800 }, true).down).toBe(true);
    expect(endsShown({ top, height: 8000, view: 800 }, false).down).toBe(false);
    expect(endsShown({ top: 7200, height: 8000, view: 800 }, true).down).toBe(false);
  });
});
