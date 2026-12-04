import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdInPlace, MAX_HOLD_MS, QUIET_MS } from "./arrival-hold";

// A scroll container 700 px high whose content moves under the sentence
// arrived at: the sentence's place in the content (`at`), the container's
// scroll, and the size changes a ResizeObserver would report.

const HEIGHT = 700;
const LINE = 40;

class Page extends EventTarget {
  scrollTop = 0;
  readonly children = [{} as Element];
  getBoundingClientRect() {
    return { top: 0, bottom: HEIGHT };
  }
}

/** `centered`: arrived by scrolling, the sentence in the middle; else seen near the top. */
function setup({ centered = true } = {}) {
  const page = new Page();
  let at = 5_000;
  const sentence = {
    getBoundingClientRect: () => ({ top: at - page.scrollTop, bottom: at - page.scrollTop + LINE }),
    scrollIntoView: () => {
      page.scrollTop = at - HEIGHT / 2;
    },
  };
  page.scrollTop = centered ? at - HEIGHT / 2 : at - 100;
  let resized = () => {};
  const observed: Element[] = [];
  let disconnected = false;
  const stop = holdInPlace(page, () => sentence, {
    observer: (callback) => {
      resized = callback;
      return {
        observe: (element) => observed.push(element),
        disconnect: () => (disconnected = true),
      };
    },
  });
  /** What was laid out above the sentence grows by `px`, and is reported. */
  const grow = (px: number) => {
    at += px;
    resized();
  };
  /** Where the sentence is seen, from the container's top. */
  const offset = () => at - page.scrollTop;
  return {
    page,
    stop,
    grow,
    offset,
    observed,
    disconnected: () => disconnected,
  };
}

describe("holding the sentence arrived at", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("brings it back to the middle when the page above it takes it out of sight", () => {
    const { grow, offset, observed } = setup();
    expect(observed).toHaveLength(1);
    expect(offset()).toBe(HEIGHT / 2);
    grow(1_132);
    expect(offset()).toBe(HEIGHT / 2);
    grow(-400);
    expect(offset()).toBe(HEIGHT / 2);
  });

  it("moves nothing while it stays in sight, even when it was in view without scrolling", () => {
    const { grow, offset } = setup({ centered: false });
    expect(offset()).toBe(100);
    grow(200);
    expect(offset()).toBe(300);
    grow(HEIGHT);
    expect(offset()).toBe(HEIGHT / 2);
  });

  it("lets go as soon as the user scrolls", () => {
    const { page, grow, offset, disconnected } = setup();
    page.dispatchEvent(new Event("wheel"));
    expect(disconnected()).toBe(true);
    grow(1_132);
    expect(offset()).toBe(HEIGHT / 2 + 1_132);
  });

  it("lets go on a scrolling key or a press on the scrollbar, not on other keys", () => {
    const keyed = setup();
    keyed.page.dispatchEvent(Object.assign(new Event("keydown"), { key: "a" }));
    expect(keyed.disconnected()).toBe(false);
    keyed.page.dispatchEvent(Object.assign(new Event("keydown"), { key: "PageUp" }));
    expect(keyed.disconnected()).toBe(true);

    const pressed = setup();
    pressed.page.dispatchEvent(new Event("pointerdown"));
    expect(pressed.disconnected()).toBe(true);
  });

  it("ends once the page is quiet, and never lasts longer than its bound", () => {
    const quiet = setup();
    vi.advanceTimersByTime(QUIET_MS - 1);
    quiet.grow(10);
    vi.advanceTimersByTime(QUIET_MS - 1);
    expect(quiet.disconnected()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(quiet.disconnected()).toBe(true);

    const busy = setup();
    for (let elapsed = 0; elapsed < MAX_HOLD_MS; elapsed += QUIET_MS / 2) {
      busy.grow(10);
      vi.advanceTimersByTime(QUIET_MS / 2);
    }
    expect(busy.disconnected()).toBe(true);
  });

  it("stops when asked, and does nothing more", () => {
    const { stop, grow, offset } = setup();
    stop();
    grow(500);
    expect(offset()).toBe(HEIGHT / 2 + 500);
  });
});
