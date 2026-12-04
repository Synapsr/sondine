import { parseHTML } from "linkedom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Parts that write « today » from the clock render again at midnight.

const dom = parseHTML("<!doctype html><html><body></body></html>");
vi.stubGlobal("window", dom.window);
vi.stubGlobal("document", dom.document);
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { useToday } = await import("./today");

const seen: string[] = [];
function Harness() {
  seen.push(useToday());
  return null;
}

let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 4, 23, 59, 0));
  seen.length = 0;
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

describe("useToday", () => {
  it("says the new day once midnight has passed, and only then", () => {
    act(() => root.render(createElement(Harness)));
    expect(seen.at(-1)).toBe("2026-12-04");
    act(() => vi.advanceTimersByTime(30_000));
    expect(seen.at(-1)).toBe("2026-12-04");
    act(() => vi.advanceTimersByTime(31_000));
    expect(seen.at(-1)).toBe("2026-12-05");
    const renders = seen.length;
    act(() => vi.advanceTimersByTime(3_600_000));
    expect(seen.length).toBe(renders);
  });
});
