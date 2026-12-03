import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { m } from "../../paraglide/messages.js";
import { getLocale, overwriteGetLocale } from "../../paraglide/runtime.js";

// The card once Sondine was updated (Téo, 2026-12-03): the version, a cross
// to close it, and « Nouveautés » to the version on the site's changelog.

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
  it("names the version, closes with a cross, and leads to the site's changelog at that version", () => {
    const html = card("0.20.0");
    expect(html).toContain(`aria-label="${m.update_card_version({ version: "0.20.0" })}"`);
    expect(html).toContain(">0.20.0</h2>");
    expect(html).toContain(`aria-label="${m.update_close()}"`);
    expect(html).toContain('href="https://sondine.app/changelog#v0.20.0"');
    expect(html).toContain(m.update_whats_new());
  });

  it("leads to the French changelog in French", () => {
    const base = getLocale;
    try {
      overwriteGetLocale(() => "fr");
      expect(card("0.20.0")).toContain('href="https://sondine.app/fr/changelog#v0.20.0"');
    } finally {
      overwriteGetLocale(base);
    }
  });

  it("is not there once closed", () => {
    expect(card(null)).toBe("");
  });
});
