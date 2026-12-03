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
    expect(hasNews(all, TODAY, NOW, null)).toBe(true);
    expect(hasNews(all, TODAY, NOW, { day: "2026-12-02", atMs: NOW - DAY })).toBe(true);
    const quiet = [
      commitment({ id: "late", due: "2026-11-28" }),
      commitment({ id: "owed", who: them, to: me, startMs: NOW - 12 * DAY }),
    ];
    // The last note, yesterday, already said both.
    expect(hasNews(quiet, TODAY, NOW, { day: "2026-12-02", atMs: NOW - DAY })).toBe(false);
    // A date passed since the last note is news.
    expect(hasNews(quiet, TODAY, NOW, { day: "2026-11-27", atMs: NOW - 6 * DAY })).toBe(true);
    expect(hasNews([], TODAY, NOW, null)).toBe(false);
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

  it("offers no draft for what is not an action in the infinitive", () => {
    expect(followUpDraft("Paul fait les fiches recettes", voices, "P2", "fr")).toBeNull();
    expect(followUpDraft("Le devis est prêt", voices, "P2", "fr")).toBeNull();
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

describe("review of #67", () => {
  const voices = [
    { ref: "P1", name: null, self: true },
    { ref: "P2", name: "Paul", self: false },
    { ref: "P3", name: "Alice", self: false },
    { ref: "P4", name: null, self: false },
    { ref: "P5", name: "Pierre", self: false },
  ];

  it("posts when something owed enters « En attente » once its date passed (P2)", () => {
    // Promised ten days before the 3rd, due the 2nd: the note of the 2nd left it out.
    const owed = commitment({
      id: "owed-due",
      who: them,
      to: me,
      startMs: NOW - 10 * DAY,
      due: "2026-12-02",
    });
    expect(organize([owed], "2026-12-02", NOW - DAY).waiting).toEqual([]);
    expect(organize([owed], TODAY, NOW).waiting.map((c) => c.id)).toEqual(["owed-due"]);
    expect(hasNews([owed], TODAY, NOW, { day: "2026-12-02", atMs: NOW - DAY })).toBe(true);
  });

  it("elides before a name that starts with a vowel, accented ones too (P3)", () => {
    expect(followUpDraft("Parler de {P3} à l'équipe", voices, "P2", "fr")).toBe(
      "Bonjour Paul, tu as pu parler d'Alice à l'équipe ?",
    );
    expect(
      followUpDraft(
        "Dire que {P3} vient",
        [...voices, { ref: "P6", name: "Émile", self: false }],
        "P2",
        "fr",
      ),
    ).toBe("Bonjour Paul, tu as pu dire qu'Alice vient ?");
    expect(
      followUpDraft(
        "Parler de {P6}",
        [...voices, { ref: "P6", name: "Émile", self: false }],
        "P2",
        "fr",
      ),
    ).toBe("Bonjour Paul, tu as pu parler d'Émile ?");
    expect(followUpDraft("Parler de {P4}", voices, "P2", "fr")).toBe(
      "Bonjour Paul, tu as pu parler de … ?",
    );
    expect(followUpDraft("Parler de {P2}", voices, "P3", "fr")).toBe(
      "Bonjour Alice, tu as pu parler de Paul ?",
    );
  });

  it("offers no draft for a full sentence, in English as in French (P3)", () => {
    expect(followUpDraft("Paul will send the invoice", voices, "P2", "en")).toBeNull();
    expect(followUpDraft("{P2} sends the invoice", voices, "P2", "en")).toBeNull();
    expect(followUpDraft("She is sending the invoice", voices, "P2", "en")).toBeNull();
    expect(followUpDraft("Pierre envoie le devis", voices, "P5", "fr")).toBeNull();
    expect(followUpDraft("{P5} envoie le devis", voices, "P5", "fr")).toBeNull();
    // A line the user rewrote reads by the same rules.
    expect(followUpDraft("Send me the signed quote", voices, "P2", "en")).toBe(
      "Hi Paul, did you get a chance to send me the signed quote?",
    );
    expect(followUpDraft("Il doit rappeler le garage", voices, "P2", "fr")).toBeNull();
  });
});

describe("the user in a follow-up, as the journal writes it (#65)", () => {
  const voices = [
    { ref: "P1", name: null, self: true },
    { ref: "P2", name: "Paul", self: false },
  ];

  it.each([
    ["Envoyer à {P1} le devis", "Bonjour Paul, tu as pu m'envoyer le devis ?"],
    ["Tenir {P1} au courant", "Bonjour Paul, tu as pu me tenir au courant ?"],
    ["Venir chercher {P1} à la gare", "Bonjour Paul, tu as pu venir me chercher à la gare ?"],
    // Already read with `selfAsPronoun`, as `journal.commitments` gives it.
    ["M'envoyer le devis", "Bonjour Paul, tu as pu m'envoyer le devis ?"],
  ])("« %s » gives « %s »", (action, draft) => {
    expect(followUpDraft(action, voices, "P2", "fr")).toBe(draft);
  });

  it("offers none where the journal keeps « à moi », rather than « tu as pu envoyer le devis à moi ? »", () => {
    expect(followUpDraft("Envoyer le devis à {P1}", voices, "P2", "fr")).toBeNull();
    expect(followUpDraft("Envoyer le devis à {P1} avant vendredi", voices, "P2", "fr")).toBeNull();
  });

  it("says « me » in English", () => {
    expect(followUpDraft("Send the quote to {P1}", voices, "P2", "en")).toBe(
      "Hi Paul, did you get a chance to send the quote to me?",
    );
  });
});
