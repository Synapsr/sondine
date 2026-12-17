import type { StoredJournalItem } from "@sondine/db";
import { describe, expect, it } from "vitest";
import { commitmentOf, markAction } from "./journal-services";

// A commitment owed to the user, read again after the app's language changed
// (Téo, 2026-12-03): invented lines, none from a real transcript.

function owed(text: string, language: string | null, edited = false): StoredJournalItem {
  return {
    itemId: 1,
    markId: null,
    episodeId: 1,
    kind: "commitment",
    text,
    edited,
    status: "open",
    whoRef: "P2",
    toRef: "P1",
    due: null,
    dueText: null,
    startMs: 0,
    stale: false,
    citations: [],
    voices: {
      P1: { label: "mic/0/0", name: null, personId: null, self: true, ordinal: 0, guess: null },
      P2: { label: "mic/0/1", name: "Jules", personId: 2, self: false, ordinal: 1, guess: null },
    },
    language,
    brief: null,
    doneHint: null,
  };
}

describe("a commitment owed to the user", () => {
  it("reads in the language its pass wrote it in, whatever the app's is now", () => {
    expect(commitmentOf(owed("Rappeler {P1}", "fr")).text).toBe("Me rappeler");
    expect(commitmentOf(owed("Keep {P1} posted", "en")).text).toBe("Keep me posted");
  });

  it("reads by its own words when its pass did not say, and stays as written when they do not tell", () => {
    expect(commitmentOf(owed("Tenir {P1} au courant", null)).text).toBe("Me tenir au courant");
    expect(commitmentOf(owed("Rappeler {P1}", null)).text).toBe("Rappeler {P1}");
    expect(commitmentOf(owed("Keep {P1} posted", null)).text).toBe("Keep {P1} posted");
  });

  it("reads « Moi » an older model wrote out as the user, and leaves the rest", () => {
    // Invented, like two real titles: « Moi » where `{P1}` belongs.
    expect(commitmentOf(owed("Tenir Moi au courant des projets", "fr")).text).toBe(
      "Me tenir au courant des projets",
    );
    expect(commitmentOf(owed("Donner de l'argent à Moi pour le loyer", "fr")).text).toBe(
      "Donner de l'argent à moi pour le loyer",
    );
    expect(commitmentOf(owed("Moi aussi passer au marché", "fr")).text).toBe(
      "Moi aussi passer au marché",
    );
    expect(commitmentOf(owed("Tenir moi au courant", "fr")).text).toBe("Tenir moi au courant");
    expect(commitmentOf(owed("Tenir Moi au courant", "fr", true)).text).toBe(
      "Tenir Moi au courant",
    );
  });

  it("keeps the user's own words", () => {
    expect(commitmentOf(owed("Tenir {P1} au courant", "fr", true)).text).toBe(
      "Tenir {P1} au courant",
    );
  });
});

describe("a commitment's brief", () => {
  const brief = (byProvider: boolean) => ({
    ...owed("Rappeler {P1}", "fr"),
    brief: {
      status: "written" as const,
      byProvider,
      title: "Me rappeler pour le devis de la cuisine",
      context: "Jules attend la réponse de la banque.",
      citations: [],
    },
  });

  it("shows the one the user's Claude wrote", () => {
    expect(commitmentOf(brief(true)).brief?.title).toBe("Me rappeler pour le devis de la cuisine");
  });

  it("keeps this Mac's to itself until it measures reliable", () => {
    expect(commitmentOf(brief(false)).brief).toBeNull();
  });
});

describe("a word on a line, as ⌘Z names it", () => {
  it("tells a tick from an untick, a commitment from a line", () => {
    expect(markAction({ status: "done" }, "commitment")).toBe("commitment-done");
    expect(markAction({ status: "open" }, "commitment")).toBe("commitment-open");
    expect(markAction({ status: "dismissed" }, "commitment")).toBe("commitment-dismiss");
    expect(markAction({ status: "dismissed" }, "event")).toBe("line-dismiss");
    expect(markAction({ text: "Envoyer le devis signé" }, "commitment")).toBe("journal-text");
    expect(markAction({ due: null }, "commitment")).toBe("journal-due");
  });
});
