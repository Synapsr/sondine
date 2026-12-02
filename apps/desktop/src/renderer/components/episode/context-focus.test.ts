import { afterEach, describe, expect, it, vi } from "vitest";
import { focusWhenMounted } from "./context-focus";

// A pin opens the Context tab, whose entry mounts a frame or two later.

describe("focusing a pinned item once its tab shows it", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("waits for the entry, then scrolls to it and gives it the focus", () => {
    const entry = { scrollIntoView: vi.fn(), focus: vi.fn() };
    let mounted = false;
    const frames: (() => void)[] = [];
    vi.stubGlobal("document", { getElementById: () => (mounted ? entry : null) });
    vi.stubGlobal("window", { requestAnimationFrame: (run: () => void) => frames.push(run) });
    focusWhenMounted("context-item-7");
    expect(entry.focus).not.toHaveBeenCalled();
    mounted = true;
    frames.shift()?.();
    expect(entry.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    expect(entry.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("gives up after its frames when the entry never shows", () => {
    const frames: (() => void)[] = [];
    vi.stubGlobal("document", { getElementById: () => null });
    vi.stubGlobal("window", { requestAnimationFrame: (run: () => void) => frames.push(run) });
    focusWhenMounted("context-item-7", 2);
    while (frames.length > 0) frames.shift()?.();
    expect(frames).toHaveLength(0);
  });
});
