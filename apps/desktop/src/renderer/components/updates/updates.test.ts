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
      closeReady: { mutationOptions: () => ({ mutationFn: async () => null }) },
      install: { mutationOptions: () => ({ mutationFn: async () => null }) },
      setAutomatic: { mutationOptions: () => ({ mutationFn: async () => null }) },
    },
  },
}));

const { SidebarUpdateNote, SidebarUpdateReady } = await import("./updates");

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

function readyCard(updates: Record<string, unknown> | null) {
  const client = new QueryClient();
  client.setQueryData(["status"], {
    updates:
      updates === null
        ? { automatic: false, available: null, phase: "idle", waitingFor: [], closedReady: null }
        : {
            automatic: true,
            available: { version: "0.20.1", url: "https://example.org" },
            phase: "ready",
            waitingFor: ["in-use"],
            requested: false,
            closedReady: null,
            ...updates,
          },
  });
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(SidebarUpdateReady)),
  );
}

describe("the card of a ready version", () => {
  it("names the version, says it installs alone, offers « Redémarrer » and a cross", () => {
    const html = readyCard({});
    expect(html).toContain(`aria-label="${m.update_ready_card({ version: "0.20.1" })}"`);
    expect(html).toContain(">0.20.1</h2>");
    expect(html).toContain(m.update_ready_when());
    expect(html).toContain(`>${m.update_ready_restart()}<`);
    expect(html).toContain(`aria-label="${m.update_close()}"`);
  });

  it("says on its line that a call holds it, and keeps « Redémarrer » on one line", () => {
    const html = readyCard({ waitingFor: ["call", "in-use"] });
    expect(html).toContain(m.update_ready_after_idle({ after: m.update_after_call() }));
    expect(html).not.toContain(m.update_ready_when());
    expect(html).toContain(`>${m.update_ready_restart()}<`);
    expect(html).toContain("whitespace-nowrap");
  });

  it("says « Redémarrage… », disabled, once asked while something holds it", () => {
    const html = readyCard({ waitingFor: ["transcription"], requested: true });
    expect(html).toContain(m.update_ready_after({ after: m.update_after_transcription() }));
    expect(html).toContain(`>${m.update_ready_restarting()}<`);
    expect(html).toMatch(/<button[^>]*disabled/);
  });

  it("is not there when nothing was found without the yes", () => {
    expect(readyCard(null)).toBe("");
  });
});
