import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { m } from "../../paraglide/messages.js";

// The card once Sondine was updated (Téo, 2026-12-03): the version and its
// name, « Fermer » on the left, a real button to the notes on the right.

vi.stubGlobal(
  "RELEASE_NOTES",
  "Hear it: listen to a conversation again.\n\n### New\n\n#### Listen again\n\nPlay it from its page.",
);

vi.mock("../../core/orpc", () => ({
  errorMessage: String,
  orpc: {
    status: {
      watch: {
        experimental_liveOptions: () => ({
          queryKey: ["status"],
          queryFn: () => new Promise(() => {}),
        }),
      },
    },
    updates: {
      closeNote: { mutationOptions: () => ({ mutationFn: async () => null }) },
      setAutomatic: { mutationOptions: () => ({ mutationFn: async () => null }) },
    },
  },
}));

const { SidebarUpdateNote } = await import("./updates");

function card(updated: string | null) {
  const client = new QueryClient();
  client.setQueryData(["status"], { updates: { updated } });
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(SidebarUpdateNote)),
  );
}

describe("the update card", () => {
  it("shows the version, its name, then « Fermer » before the notes' button", () => {
    const html = card("0.20.0");
    expect(html).toContain(m.update_card_version({ version: "0.20.0" }));
    expect(html).toContain(">Hear it</h2>");
    const buttons = [...html.matchAll(/<button[^>]*>(.*?)<\/button>/gu)].map(([, inner = ""]) =>
      inner.replace(/<[^>]+>/gu, ""),
    );
    expect(buttons).toEqual([m.update_close(), m.update_whats_new()]);
  });

  it("is not there once closed", () => {
    expect(card(null)).toBe("");
  });
});
