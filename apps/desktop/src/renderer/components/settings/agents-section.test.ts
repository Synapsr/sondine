import type { AgentsStatus } from "@sondine/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { parseHTML } from "linkedom";
import { act, createElement, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Settings ▸ Agents (Téo, 2026-12-03), on a core that answers as core does,
// with invented agents: connected agents as rows, revoked keys folded away,
// one button to connect another, and the reads only behind « Show ».

const core = vi.hoisted(() => ({ status: null as AgentsStatus | null }));

vi.mock("../../core/orpc", () => ({
  errorMessage: String,
  orpc: {
    agents: {
      key: () => ["agents"],
      status: {
        queryKey: () => ["agents", "status"],
        queryOptions: () => ({
          queryKey: ["agents", "status"],
          queryFn: () => Promise.resolve(core.status),
        }),
      },
      setEnabled: { mutationOptions: (options: object) => ({ ...options, mutationFn: vi.fn() }) },
      revoke: { mutationOptions: (options: object) => ({ ...options, mutationFn: vi.fn() }) },
      remove: { mutationOptions: (options: object) => ({ ...options, mutationFn: vi.fn() }) },
      connectApp: { mutationOptions: (options: object) => ({ ...options, mutationFn: vi.fn() }) },
      create: { mutationOptions: (options: object) => ({ ...options, mutationFn: vi.fn() }) },
    },
  },
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
}));

// Base UI's dialogs need a real browser: here, a dialog shows its content while open.
vi.mock("@sondine/ui/components/dialog", async (actual) => {
  const real = await actual<typeof import("@sondine/ui/components/dialog")>();
  const plain = ({ children }: { children?: ReactNode }) => createElement("div", null, children);
  return {
    ...real,
    Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
      open ? createElement("section", { "data-dialog": "" }, children) : null,
    DialogPopup: ({ side, children }: { side?: string; children: ReactNode }) =>
      createElement("div", { "data-side": side ?? "center" }, children),
    DialogTitle: plain,
    DialogDescription: plain,
    DialogFooter: plain,
    DialogClose: ({ children }: { children: ReactNode }) => createElement("button", null, children),
  };
});

const dom = parseHTML("<!doctype html><html><body></body></html>");
vi.stubGlobal("window", dom.window);
vi.stubGlobal("document", dom.document);
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
// Base UI checks elements against the DOM's own classes.
for (const name of [
  "Node",
  "Element",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLButtonElement",
] as const) {
  vi.stubGlobal(name, dom[name]);
}
const { createRoot } = await import("react-dom/client");
const { m } = await import("../../paraglide/messages.js");
const { AgentsSection } = await import("./agents-section");

const NOW = Date.UTC(2026, 11, 3, 10);
const status = (relayPath: string | null): AgentsStatus => ({
  enabled: true,
  listening: true,
  relayPath,
  agents: [
    {
      id: 1,
      name: "Grok",
      createdAtMs: NOW,
      lastUsedAtMs: null,
      revokedAtMs: null,
      connected: false,
    },
    {
      id: 2,
      name: "Codex",
      createdAtMs: NOW,
      lastUsedAtMs: NOW,
      revokedAtMs: null,
      connected: true,
    },
    {
      id: 3,
      name: "Claude Code",
      createdAtMs: NOW,
      lastUsedAtMs: NOW,
      revokedAtMs: NOW,
      connected: false,
    },
  ],
  apps: [],
  calls: [
    {
      id: 1,
      agentId: 2,
      agentName: "Codex",
      atMs: NOW,
      tool: "get_status",
      outcome: "ok",
      durationMs: 12,
      episodeId: null,
      episodeStartedAtMs: null,
      personId: null,
      personName: null,
      day: null,
      words: null,
      results: null,
    },
  ],
});

let root: Root;
const text = () => dom.document.body.textContent ?? "";
const button = (label: string) => {
  const found = [...dom.document.querySelectorAll("button")].find((b) => b.textContent === label);
  if (found === undefined) throw new Error(`no button ${label}`);
  return found;
};

async function render(next: AgentsStatus) {
  core.status = next;
  const container = dom.document.createElement("div");
  dom.document.body.replaceChildren(container);
  root = createRoot(container);
  const client = new QueryClient();
  act(() =>
    root.render(createElement(QueryClientProvider, { client }, createElement(AgentsSection))),
  );
  await vi.waitFor(() => expect(text()).toContain("Codex"));
}

beforeEach(() => {
  core.status = null;
});
afterEach(() => act(() => root.unmount()));

describe("Settings ▸ Agents", () => {
  it("lists the connected agents, and folds the revoked keys away", async () => {
    await render(status("/Applications/Sondine.app/sondine-mcp"));
    expect(text()).toContain(m.agents_connected_title());
    expect(text()).toContain("Grok");
    expect(text()).toContain(m.agents_revoked_keys({ count: 1 }));
    expect(text()).not.toContain("Claude Code");
    act(() => button(m.agents_show()).click());
    expect(text()).toContain("Claude Code");
    expect(text()).toContain(m.agents_remove());
  });

  it("keeps the reads off the page, in a drawer behind « Show »", async () => {
    await render(status("/Applications/Sondine.app/sondine-mcp"));
    expect(text()).not.toContain(m.agents_read_status());
    const show = [...dom.document.querySelectorAll("button")].filter(
      (b) => b.textContent === m.agents_show(),
    );
    act(() => show.at(-1)?.click());
    expect(dom.document.querySelector('[data-side="end"]')?.textContent).toContain(
      m.agents_read_status(),
    );
  });

  it("offers one way to connect an agent, which says why a build cannot", async () => {
    await render(status("/Applications/Sondine.app/sondine-mcp"));
    const connect = button(m.agents_connect_button());
    expect(connect.disabled).toBe(false);
    act(() => connect.click());
    expect(dom.document.querySelector("[data-dialog]")?.textContent).toContain(m.agents_other());
    act(() => root.unmount());
    await render(status(null));
    expect(text()).toContain(m.agents_no_relay());
    expect(button(m.agents_connect_button()).disabled).toBe(true);
  });
});
