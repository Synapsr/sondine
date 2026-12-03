import { parseHTML } from "linkedom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerSnapshot } from "./player-store";

// Where the player shows as the person moves through the window: the page
// shown and the player's state change, the hook is mounted as the shell
// mounts it.

const world: { path: string; snapshot: PlayerSnapshot } = vi.hoisted(() => ({
  path: "/",
  snapshot: { episodeId: null, status: "idle", problem: null, timeline: null, seconds: 0, rate: 1 },
}));

vi.mock("@tanstack/react-router", () => ({
  useRouterState: ({ select }: { select: (state: { location: { pathname: string } }) => string }) =>
    select({ location: { pathname: world.path } }),
}));

vi.mock("./player-provider", () => ({
  usePlayerState: <T>(select: (snapshot: PlayerSnapshot) => T) => select(world.snapshot),
}));

const dom = parseHTML("<!doctype html><html><body></body></html>");
vi.stubGlobal("window", dom.window);
vi.stubGlobal("document", dom.document);
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { usePlayerShown } = await import("./player-place");

let shown = false;
function Harness() {
  shown = usePlayerShown();
  return null;
}

let root: Root;
const render = () => act(() => root.render(createElement(Harness)));
const go = (path: string) => {
  world.path = path;
  render();
};
const become = (status: PlayerSnapshot["status"], episodeId: number | null = 7) => {
  world.snapshot = { ...world.snapshot, episodeId, status };
  render();
};

beforeEach(() => {
  world.path = "/";
  world.snapshot = { ...world.snapshot, episodeId: null, status: "idle" };
  const container = dom.document.createElement("div");
  dom.document.body.replaceChildren(container);
  root = createRoot(container);
  render();
});

afterEach(() => act(() => root.unmount()));

describe("the player as the person moves", () => {
  it("stays after a pause on its page, goes on leaving, and never comes back on return", () => {
    become("playing");
    expect(shown).toBe(true);
    become("paused");
    expect(shown).toBe(true);
    go("/calendar");
    expect(shown).toBe(false);
    go("/");
    expect(shown).toBe(false);
  });

  it("follows the pages while it plays, and shows again once it plays again", () => {
    become("playing");
    go("/calendar");
    expect(shown).toBe(true);
    become("paused");
    go("/");
    expect(shown).toBe(false);
    become("playing");
    expect(shown).toBe(true);
  });

  it("shows on a conversation whatever it does", () => {
    go("/episode/7");
    become("paused");
    expect(shown).toBe(true);
  });
});
