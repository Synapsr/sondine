import { describe, expect, it } from "vitest";
import {
  dayBefore,
  daysWaiting,
  followUpDraft,
  hasNews,
  organize,
  type OrganizedCommitment,
} from "./organize";

// Invented commitments and names, none from a real transcript.

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 3, 8);
const TODAY = "2026-12-03";
const me = { self: true };
const them = { self: false };

const commitment = (fields: Partial<OrganizedCommitment> & { readonly id: string }) => ({
  status: "open" as const,
  due: null,
  startMs: NOW - DAY,
  who: me,
  to: them,
  ...fields,
});

describe("the note's lists", () => {
  const all = [
    commitment({ id: "today", due: TODAY }),
    commitment({ id: "late", due: "2026-12-01" }),
    commitment({ id: "later", due: "2026-12-10" }),
    commitment({ id: "done-late", due: "2026-12-01", status: "done" }),
    commitment({ id: "owed-old", who: them, to: me, startMs: NOW - 9 * DAY }),
    commitment({ id: "owed-new", who: them, to: me, startMs: NOW - 2 * DAY }),
    commitment({ id: "owed-ahead", who: them, to: me, startMs: NOW - 9 * DAY, due: "2026-12-20" }),
    commitment({ id: "owed-month", who: them, to: me, startMs: NOW - 40 * DAY }),
    commitment({ id: "between-others", who: them, to: them, startMs: NOW - 9 * DAY }),
  ];
  const lists = organize(all, TODAY, NOW);

  it("keeps the user's due today, the user's late, and what waits on others for a week", () => {
    expect(lists.today.map((c) => c.id)).toEqual(["today"]);
    expect(lists.overdue.map((c) => c.id)).toEqual(["late"]);
    expect(lists.waiting.map((c) => c.id)).toEqual(["owed-old"]);
  });

  it("posts when something is new since the last note, and only then", () => {
    expect(hasNews(lists, null)).toBe(true);
    expect(hasNews(lists, { day: "2026-12-02", atMs: NOW - DAY })).toBe(true);
    const quiet = organize(
      [
        commitment({ id: "late", due: "2026-11-28" }),
        commitment({ id: "owed", who: them, to: me, startMs: NOW - 12 * DAY }),
      ],
      TODAY,
      NOW,
    );
    // The last note, yesterday, already said both.
    expect(hasNews(quiet, { day: "2026-12-02", atMs: NOW - DAY })).toBe(false);
    // A date passed since the last note is news.
    expect(hasNews(quiet, { day: "2026-11-27", atMs: NOW - 6 * DAY })).toBe(true);
    expect(hasNews(organize([], TODAY, NOW), null)).toBe(false);
  });

  it("counts days on the calendar", () => {
    expect(dayBefore("2026-03-01", 1)).toBe("2026-02-28");
    expect(daysWaiting("2026-11-24", TODAY)).toBe(9);
  });
});

describe("the follow-up draft", () => {
  const voices = [
    { ref: "P1", name: null, self: true },
    { ref: "P2", name: "Paul", self: false },
    { ref: "P3", name: null, self: false },
  ];

  it.each([
    ["Envoyer les photos du chantier", "Bonjour Paul, tu as pu envoyer les photos du chantier ?"],
    ["S'occuper de la salle", "Bonjour Paul, tu as pu t'occuper de la salle ?"],
    ["Se renseigner sur les horaires.", "Bonjour Paul, tu as pu te renseigner sur les horaires ?"],
    ["Aller se renseigner à la mairie", "Bonjour Paul, tu as pu aller te renseigner à la mairie ?"],
    ["Me tenir au courant", "Bonjour Paul, tu as pu me tenir au courant ?"],
    ["M'envoyer le devis", "Bonjour Paul, tu as pu m'envoyer le devis ?"],
    [
      "Demander à la mairie de Vannes si le stand du marché de Noël reste libre le samedi 12",
      "Bonjour Paul, tu as pu demander à la mairie de Vannes si le stand du marché de Noël reste libre le samedi 12 ?",
    ],
    ["Voir s'il reste des places", "Bonjour Paul, tu as pu voir s'il reste des places ?"],
    ["Présenter {P3} à l'équipe", "Bonjour Paul, tu as pu présenter … à l'équipe ?"],
    ["Envoyer le PDF", "Bonjour Paul, tu as pu envoyer le PDF ?"],
  ])("« %s » gives « %s »", (action, draft) => {
    expect(followUpDraft(action, voices, "P2", "fr")).toBe(draft);
  });

  it("quotes what is not an action in the infinitive, rather than conjugate it", () => {
    expect(followUpDraft("Paul fait les fiches recettes", voices, "P2", "fr")).toBe(
      "Bonjour Paul, des nouvelles pour « Paul fait les fiches recettes » ?",
    );
  });

  it("names nobody for a voice without a name", () => {
    expect(followUpDraft("Rappeler le garage", voices, "P3", "fr")).toBe(
      "Bonjour, tu as pu rappeler le garage ?",
    );
    expect(followUpDraft("Call the garage back", voices, null, "en")).toBe(
      "Hi, did you get a chance to call the garage back?",
    );
  });

  it("asks in English", () => {
    expect(followUpDraft("Keep me posted", voices, "P2", "en")).toBe(
      "Hi Paul, did you get a chance to keep me posted?",
    );
  });
});
