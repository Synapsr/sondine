import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { landOnSetting } from "./settings-landing";

// A setting found opens its page on it: the row lights up. A setting shown
// only once another is on leads to that one. Leaving the page stops the search.

let document: Document;

beforeEach(() => {
  const dom = parseHTML("<!doctype html><html><body></body></html>");
  ({ document } = dom);
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
  vi.stubGlobal("cancelAnimationFrame", (frame: number) => clearTimeout(frame));
});

afterEach(() => vi.unstubAllGlobals());

function row(id: string): HTMLElement {
  const element = document.createElement("div");
  element.setAttribute("data-setting", id);
  Object.assign(element, { scrollIntoView: () => {} });
  document.body.append(element);
  return element;
}

const lit = (element: HTMLElement) => element.classList.contains("setting-found");

describe("landOnSetting", () => {
  it("lights the row once its page shows it", async () => {
    const landing = landOnSetting("zones");
    await new Promise((resolve) => setTimeout(resolve, 5));
    const zones = row("zones");
    expect(await landing).toBe("zones");
    expect(lit(zones)).toBe(true);
  });

  it("leads to the setting it needs when its own row never shows", async () => {
    const phone = row("phone");
    expect(await landOnSetting("tailscale", { orElse: "phone" })).toBe("phone");
    expect(lit(phone)).toBe(true);
  });

  it("prefers the row itself when it shows a little after the one it needs", async () => {
    row("phone");
    const landing = landOnSetting("tailscale", { orElse: "phone" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const tailscale = row("tailscale");
    expect(await landing).toBe("tailscale");
    expect(lit(tailscale)).toBe(true);
  });

  it("stops when the page is left, and lights nothing after", async () => {
    const stop = new AbortController();
    const landing = landOnSetting("zones", { signal: stop.signal });
    stop.abort();
    expect(await landing).toBeNull();
    const zones = row("zones");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lit(zones)).toBe(false);
  });

  it("gives up on a row that never comes", async () => {
    expect(await landOnSetting("nowhere", { tries: 3 })).toBeNull();
  });
});
