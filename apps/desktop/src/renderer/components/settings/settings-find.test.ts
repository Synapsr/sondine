import { parseHTML } from "linkedom";
import { createElement, useRef, useState } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingsPage } from "../../routes/search-params";

// Settings' search, mounted as Settings mounts it: the words typed stay while
// the page re-renders, ↓ and ↩ open the setting chosen, and another section
// clears them.

const navigated = vi.hoisted(() => [] as unknown[]);

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => (to: unknown) => {
    navigated.push(to);
    return Promise.resolve();
  },
}));

// ⌘F comes from the app's shortcuts (Settings ▸ Raccourcis): not pressed here.
vi.mock("../../shortcuts/shortcuts-provider", () => ({ useShortcut: () => {} }));

// React looks for a DOM once, when it loads: the window comes first. It types
// through input events where `oninput` is known, as in a browser.
const dom = parseHTML("<!doctype html><html><body></body></html>");
const { document } = dom;
Object.assign(document, { oninput: null });
vi.stubGlobal("window", dom.window);
vi.stubGlobal("document", document);
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { m } = await import("../../paraglide/messages.js");
const { SettingsFindField, SettingsFound, useSettingsFind } = await import("./settings-find");

const title = (page: SettingsPage) => page;

let moveTo: (at: string) => void = () => {};

function Harness() {
  const [at, setAt] = useState("privacy/");
  moveTo = setAt;
  const find = useSettingsFind(title, at);
  const field = useRef<HTMLInputElement>(null);
  return createElement(
    "div",
    null,
    createElement(SettingsFindField, {
      query: find.query,
      onQuery: find.setQuery,
      onKeyDown: find.onKeyDown,
      inputRef: field,
    }),
    find.query.trim().length >= 2
      ? createElement(SettingsFound, {
          query: find.query,
          found: find.found,
          active: find.active,
          onActive: find.setActive,
          pageTitle: title,
          pageIcon: () => null,
        })
      : null,
  );
}

let root: Root;

beforeEach(() => {
  navigated.length = 0;
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  root = createRoot(container);
  act(() => root.render(createElement(Harness)));
});

afterEach(() => act(() => root.unmount()));

const input = () => {
  const found = document.querySelector("input");
  if (found === null) throw new Error("no field");
  return found;
};

/** Types as a person does, one letter at a time, each one an input event. */
function type(text: string) {
  for (const letter of text) {
    act(() => {
      const field = input();
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
      setter?.call(field, field.value + letter);
      field.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
  }
}

function press(key: string) {
  act(() => {
    // linkedom has no KeyboardEvent: an event carrying its key, as React reads it.
    const event = new window.Event("keydown", { bubbles: true });
    Object.defineProperty(event, "key", { value: key });
    input().dispatchEvent(event);
  });
}

const options = () => [...document.querySelectorAll('[role="option"]')];

describe("Settings' search", () => {
  it("keeps every letter typed, and shows the settings found", () => {
    type("zone");
    expect(input().value).toBe("zone");
    expect(options().length).toBeGreaterThan(0);
    expect(document.body.textContent).toContain(m.settings_privacy_zones());
  });

  it("opens the setting chosen with the keys", () => {
    type("vpn");
    expect(options().length).toBe(1);
    press("Enter");
    expect(navigated).toEqual([
      { to: "/settings/$page", params: { page: "phone" }, search: { setting: "tailscale" } },
    ]);
  });

  it("moves the choice with the arrows", () => {
    type("micro");
    const count = options().length;
    expect(count).toBeGreaterThan(1);
    press("ArrowDown");
    expect(options()[1]?.getAttribute("aria-selected")).toBe("true");
    press("Enter");
    expect(navigated).toHaveLength(1);
  });

  it("clears its words when another section opens, and on Escape", () => {
    type("zone");
    act(() => moveTo("phone/"));
    expect(input().value).toBe("");
    type("zone");
    press("Escape");
    expect(input().value).toBe("");
  });
});
