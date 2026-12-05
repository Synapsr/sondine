import type { ChatStatus } from "@sondine/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { parseHTML } from "linkedom";
import { act, createElement, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

// Settings ▸ Journal du jour says who writes (Téo, 2026-12-03): « Écrit par
// Claude · <the model core writes with> », this Mac's model below as the
// fallback; or « Écrit par ce Mac », its model the writer. Invented state.

const core = vi.hoisted(() => ({
  writer: "device" as "device" | "claude",
  journalChoice: null as { provider: "claude"; model: string; effort: string | null } | null,
}));

vi.mock("../../core/orpc", () => ({
  errorMessage: String,
  orpc: {
    journal: {
      key: () => ["journal"],
      day: {
        queryOptions: () => ({
          queryKey: ["journal", "day"],
          queryFn: () =>
            Promise.resolve({
              state: {
                enabled: true,
                writer: core.writer,
                writerMoved: false,
                writerAwaitsYes: false,
              },
            }),
        }),
      },
      settings: { mutationOptions: (options: object) => ({ ...options, mutationFn: vi.fn() }) },
    },
    chat: {
      status: {
        queryOptions: () => ({
          queryKey: ["chat", "status"],
          queryFn: (): Promise<Pick<ChatStatus, "journalChoice" | "providers" | "available">> =>
            Promise.resolve({
              journalChoice: core.journalChoice,
              available: [
                {
                  id: "claude",
                  name: "Claude",
                  enabled: true,
                  lab: false,
                  journalAccepted: true,
                  journalOnly: false,
                },
              ],
              providers: [
                {
                  id: "claude",
                  name: "Claude",
                  state: "ready",
                  executable: null,
                  version: "2.1.322",
                  home: null,
                  account: null,
                  problem: null,
                  refused: false,
                  models: [
                    {
                      id: "sonnet",
                      name: "Sonnet 4.6",
                      description: null,
                      efforts: [],
                      defaultEffort: null,
                      isDefault: true,
                      recommendation: null,
                    },
                    {
                      id: "opus",
                      name: "Opus 4.7",
                      description: null,
                      efforts: [],
                      defaultEffort: null,
                      isDefault: false,
                      recommendation: null,
                    },
                  ],
                },
              ],
            }),
        }),
      },
    },
  },
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => createElement("a", null, children),
}));

vi.mock("../models/model-panel", () => ({
  ModelPanel: () => createElement("div", { "data-model-panel": "" }, "Qwen 3.5 9B"),
}));

const dom = parseHTML("<!doctype html><html><body></body></html>");
vi.stubGlobal("window", dom.window);
vi.stubGlobal("document", dom.document);
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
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
const { JournalSection } = await import("./journal-section");

let root: Root;
const text = () => dom.document.body.textContent ?? "";

async function render() {
  const container = dom.document.createElement("div");
  dom.document.body.replaceChildren(container);
  root = createRoot(container);
  const client = new QueryClient();
  act(() =>
    root.render(createElement(QueryClientProvider, { client }, createElement(JournalSection))),
  );
  await vi.waitFor(() => expect(text()).toContain("Qwen"));
}

afterEach(() => act(() => root.unmount()));

describe("who writes the journal", () => {
  it("names Claude with the model chosen, and this Mac's model as the fallback", async () => {
    core.writer = "claude";
    core.journalChoice = { provider: "claude", model: "opus", effort: null };
    await render();
    await vi.waitFor(() =>
      expect(text()).toContain(
        m.settings_journal_written_by({ provider: "Claude", model: "Opus 4.7" }),
      ),
    );
    expect(text()).toContain(m.settings_journal_meanwhile());
    expect(text()).toContain(m.settings_journal_fallback());
  });

  it("names the model proposed when none was chosen yet", async () => {
    core.writer = "claude";
    core.journalChoice = null;
    await render();
    await vi.waitFor(() =>
      expect(text()).toContain(
        m.settings_journal_written_by({ provider: "Claude", model: "Sonnet 4.6" }),
      ),
    );
  });

  it("says this Mac writes, its model the writer, no fallback", async () => {
    core.writer = "device";
    core.journalChoice = null;
    await render();
    await vi.waitFor(() => expect(text()).toContain(m.settings_journal_written_device()));
    expect(text()).not.toContain(m.settings_journal_fallback());
  });
});
