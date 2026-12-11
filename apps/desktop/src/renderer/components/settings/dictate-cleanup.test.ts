import type { DictationSettings, DictationStatus } from "@sondine/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { parseHTML } from "linkedom";
import { createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { m } from "../../paraglide/messages.js";
import { CleanupRows } from "./dictate-cleanup";

// « Avec » under « Nettoyer » (ADR 064): when this Mac's last cleanups all came
// past their deadline, it says Léger is too slow here for now and offers Claude
// or no cleanup. Sondine's controls are plain elements here: Base UI needs a
// whole browser.

vi.mock("@sondine/ui/components/button", () => ({
  Button: (props: { onClick?: () => void; children: ReactNode }) =>
    createElement("button", { onClick: props.onClick }, props.children),
}));
vi.mock("@sondine/ui/components/select", () => {
  const pass = ({ children }: { children?: ReactNode }) => createElement("span", null, children);
  return {
    Select: pass,
    SelectTrigger: pass,
    SelectValue: () => null,
    SelectPopup: () => null,
    SelectItem: () => null,
  };
});
vi.mock("@sondine/ui/components/toggle-group", () => ({
  ToggleGroup: ({ children }: { children?: ReactNode }) => createElement("span", null, children),
  ToggleGroupItem: ({ children }: { children?: ReactNode }) =>
    createElement("span", null, children),
}));
vi.mock("./settings-rows", () => ({
  SettingsRow: (props: { anchor: string; description?: ReactNode; control?: ReactNode }) =>
    createElement("div", { id: props.anchor }, props.description, props.control),
  InfoLabel: ({ children }: { children?: ReactNode }) => createElement("span", null, children),
}));
vi.mock("./chat-section", () => ({ ChatConfirmDialog: () => null }));
vi.mock("../models/model-panel", () => ({ useModels: () => ({ data: { artifacts: [] } }) }));
vi.mock("../../core/orpc", () => ({ orpc: {}, errorMessage: () => "" }));

const settings = (patch: Partial<DictationSettings>) =>
  ({ cleanup: "light", cleanupWith: "mac", ...patch }) as DictationSettings;

function status(
  cleanup: Partial<DictationStatus["cleanup"]>,
  chosen: Partial<DictationSettings> = {},
): DictationStatus {
  return {
    settings: settings(chosen),
    cleanup: {
      mac: "ready",
      macTooSlow: false,
      macModel: "qwen3.5-4b-q4km",
      claude: "ready",
      ...cleanup,
    },
  } as DictationStatus;
}

let root: Root | null = null;

afterEach(async () => {
  root?.unmount();
  root = null;
  await new Promise((resolve) => setTimeout(resolve, 20));
  vi.unstubAllGlobals();
});

async function show(shown: DictationStatus, save = vi.fn()) {
  const dom = parseHTML("<!doctype html><html><body><div></div></body></html>");
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.document);
  const container = dom.document.querySelector("div");
  if (container === null) throw new Error("no container");
  root = createRoot(container);
  root.render(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(CleanupRows, { status: shown, save }),
    ),
  );
  await vi.waitFor(() =>
    expect(dom.document.querySelector("#dictate-cleanup-with")).not.toBeNull(),
  );
  const row = dom.document.querySelector("#dictate-cleanup-with");
  return { text: row?.textContent ?? "", row, save };
}

describe("Settings › Dictée › Nettoyer › Avec", () => {
  it("says Léger is too slow on this Mac for now, and offers Claude or no cleanup", async () => {
    const { text, row, save } = await show(status({ macTooSlow: true }));
    expect(text).toContain(m.settings_dictate_cleanup_mac_slow());
    const buttons = [...(row?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const by = (label: string) => buttons.find((button) => button.textContent === label);
    by(m.settings_dictate_cleanup_use_claude())?.click();
    by(m.settings_dictate_cleanup_turn_off())?.click();
    expect(save.mock.calls).toEqual([[{ cleanupWith: "claude" }], [{ cleanup: "off" }]]);
  });

  it("says nothing of speed while this Mac keeps its deadlines, or once Claude cleans", async () => {
    expect((await show(status({ macTooSlow: false }))).text).not.toContain(
      m.settings_dictate_cleanup_mac_slow(),
    );
    root?.unmount();
    root = null;
    const claude = await show(status({ macTooSlow: true }, { cleanupWith: "claude" }));
    expect(claude.text).not.toContain(m.settings_dictate_cleanup_mac_slow());
  });

  it("keeps saying what is missing on this Mac before its speed", async () => {
    const { text } = await show(status({ mac: "memory", macTooSlow: true }));
    expect(text).toContain(m.settings_dictate_cleanup_mac_memory());
    expect(text).not.toContain(m.settings_dictate_cleanup_mac_slow());
  });
});
