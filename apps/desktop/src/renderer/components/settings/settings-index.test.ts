import { describe, expect, it } from "vitest";
import { SettingsPage } from "../../routes/search-params";
import { findSettings, fold, matchRange, PAGE_WORDS, relatedOf, SETTINGS } from "./settings-index";

// Settings' search finds a setting by its name, its page, the words people
// use for it in French and English, and its muted line; accents and case
// do not count.

const TITLES: Record<SettingsPage, string> = {
  general: "Général",
  shortcuts: "Raccourcis",
  transcription: "Transcription",
  vocabulary: "Vocabulaire",
  dictation: "Dictée",
  journal: "Journal du jour",
  listening: "Écoute",
  privacy: "Confidentialité",
  retention: "Durée de conservation",
  subscription: "Abonnement",
  voices: "Voix",
  phone: "iPhone",
  ai: "IA",
  agents: "Agents",
  statistics: "Statistiques",
  data: "Données",
  advanced: "Avancé",
};
const title = (page: SettingsPage) => TITLES[page];
const ids = (query: string) => findSettings(query, title).map((found) => found.entry.id);

describe("findSettings", () => {
  it("finds nothing under two letters", () => {
    expect(ids("")).toEqual([]);
    expect(ids("m")).toEqual([]);
  });

  it("finds by the words people use, in both languages", () => {
    expect(ids("micro")).toEqual(expect.arrayContaining(["call-offers", "live"]));
    expect(ids("IA")).toEqual(expect.arrayContaining(["chat", "journal-model", "ask-model"]));
    expect(ids("mise à jour")[0]).toBe("updates");
    expect(ids("update")[0]).toBe("updates");
    expect(ids("dark")).toEqual(["theme", "shortcut-theme.toggle"]);
  });

  it("finds a page's settings by its title, accents aside", () => {
    expect(ids("confidentialite")).toEqual(
      expect.arrayContaining(["retention", "zones", "usage", "dictation-apps", "browser"]),
    );
  });

  it("says which other word found it", () => {
    const [found] = findSettings("tailscale", title);
    expect(found?.entry.id).toBe("tailscale");
    expect(findSettings("vpn", title)[0]?.by).toBe("vpn");
  });

  it("puts a match on the name before one on other words", () => {
    // « Langue » is the language's name; « english » is only one of its words.
    expect(ids("lang")[0]).toBe("language");
  });

  it("finds every shortcut of the app by its name and its words", () => {
    expect(ids("raccourci")).toContain("shortcut-search.open");
    expect(ids("palette")).toContain("shortcut-palette.open");
  });

  it("needs every word of the query", () => {
    expect(ids("zone wifi")).toEqual(["zones"]);
    expect(ids("zone xyz")).toEqual([]);
  });
});

describe("the index", () => {
  it("has one entry per id, on known pages, with lowercase words", () => {
    const seen = new Set<string>();
    for (const entry of SETTINGS) {
      expect(seen.has(entry.id)).toBe(false);
      seen.add(entry.id);
      expect(SettingsPage.options).toContain(entry.page);
      for (const word of entry.words) expect(word).toBe(word.toLocaleLowerCase());
    }
    for (const page of SettingsPage.options) expect(PAGE_WORDS[page].length).toBeGreaterThan(0);
  });

  it("leads each setting only to other settings it has", () => {
    for (const entry of SETTINGS) {
      for (const other of entry.related ?? []) {
        expect(other).not.toBe(entry.id);
        expect(SETTINGS.some((each) => each.id === other)).toBe(true);
      }
    }
    expect(relatedOf("retention").map((entry) => entry.id)).toEqual(["backup-export"]);
    expect(relatedOf("unknown")).toEqual([]);
  });

  it("leads a setting shown only once another is on to that one, on its page", () => {
    const needs = Object.fromEntries(
      SETTINGS.flatMap((entry) => (entry.requires === undefined ? [] : [[entry.id, entry]])),
    );
    expect(Object.keys(needs).sort()).toEqual(["backup-previous", "model", "tailscale"].sort());
    for (const entry of Object.values(needs)) {
      const needed = SETTINGS.find((each) => each.id === entry.requires?.id);
      expect(needed?.page).toBe(entry.page);
      expect(entry.requires?.line()).toContain(entry.label());
    }
  });
});

describe("fold and matchRange", () => {
  it("drops accents, case and apostrophes", () => {
    expect(fold("  Où l’iPhone  ")).toBe("ou l iphone");
  });

  it("marks the query's first word where it starts a word", () => {
    expect(matchRange("Reconnaître les voix", "voi")).toEqual({ start: 16, end: 19 });
    expect(matchRange("Synchronisation avec l’iPhone", "iphone")).toEqual({ start: 23, end: 29 });
    expect(matchRange("Langue", "ngu")).toBeNull();
  });
});

describe("IA and Agents, apart (ADR 063)", () => {
  it("finds Claude for Sondine on IA by « demander » and « sonnet », and the apps on Agents by « mcp »", () => {
    expect(ids("demander")).toContain("chat");
    expect(ids("ask")).toContain("chat");
    expect(ids("sonnet")).toEqual(expect.arrayContaining(["journal-model", "ask-model"]));
    expect(
      SETTINGS.filter((entry) => ["chat", "journal-model", "ask-model"].includes(entry.id)).map(
        (entry) => entry.page,
      ),
    ).toEqual(["ai", "ai", "ai"]);
    expect(ids("mcp")[0]).toBe("agents");
    expect(ids("grok")).toContain("agents");
  });
});
