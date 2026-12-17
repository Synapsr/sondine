import type { JournalCommitment, JournalVoice } from "@sondine/api";
import { describe, expect, it } from "vitest";
import {
  commitmentGroups,
  commitmentCitations,
  commitmentPeople,
  commitmentWords,
  daysWaited,
  thePoint,
  commitmentPieces,
  journalPausedLine,
  journalPieces,
  journalReading,
  journalText,
  journalVoiceHeard,
  commitmentKeys,
  journalBusy,
  commitmentSides,
  namesAny,
  SELF_KEY,
} from "./journal-view";

// Messages resolve to English in tests.

const voice = (ref: string, ordinal: number, extra: Partial<JournalVoice> = {}): JournalVoice => ({
  ref,
  name: null,
  self: false,
  ordinal,
  guess: null,
  ...extra,
});

const marie = voice("P1", 1, {
  guess: { person: { id: 2, name: "Marie", self: false }, confidence: 0.91, recognized: false },
});
const jean = voice("P2", 2, { name: "Jean" });

describe("the journal's voices", () => {
  it("cuts a line into words and voices, an unknown ref left as written", () => {
    expect(journalPieces("{P1} parle à {P2} de {P9}.", [marie, jean])).toEqual([
      marie,
      " parle à ",
      jean,
      " de {P9}.",
    ]);
  });

  it("keeps the user's names in the text to edit, and shows a guess where a sentence is cited", () => {
    expect(journalText("{P1} parle à {P2}", [marie, jean])).toBe("Voice 1 parle à Jean");
    expect(journalVoiceHeard(marie, [marie, jean])).toBe("Marie?");
    expect(journalVoiceHeard(jean, [marie, jean])).toBe("Jean");
  });

  it("names a recognized voice, marked, where the line is only read", () => {
    const sure = voice("P1", 1, {
      guess: { person: { id: 2, name: "Marie", self: false }, confidence: 0.995, recognized: true },
    });
    expect(journalVoiceHeard(sure, [sure, jean])).toBe("Marie*");
    expect(journalReading("{P1} parle à {P2}", [sure, jean])).toBe("Marie* parle à Jean");
    // Under 99 %, and in the text to edit, it stays a number.
    expect(journalReading("{P1} parle à {P2}", [marie, jean])).toBe("Voice 1 parle à Jean");
    expect(journalText("{P1} parle à {P2}", [sure, jean])).toBe("Voice 1 parle à Jean");
  });

  it("puts the voices of a commitment where its sentence names them", () => {
    const commitment = (who: JournalVoice | null, to: JournalVoice | null) =>
      ({
        text: "{P1} envoie le devis",
        who,
        to,
        voices: [marie, jean],
        edited: false,
        brief: null,
      }) as JournalCommitment;
    expect(commitmentPeople(commitment(marie, jean))).toEqual([marie, " → ", jean]);
    expect(commitmentPeople(commitment(null, marie))).toEqual(["to ", marie]);
    expect(commitmentPieces(commitment(marie, null))).toEqual([marie, " envoie le devis"]);
  });
});

const noon = (day: string) => new Date(`${day}T12:00:00`).getTime();

describe("today's commitments", () => {
  const me = voice("P1", 1, { self: true });
  const takenForMe = voice("P3", 3, {
    guess: { person: { id: 1, name: "Téo", self: true }, confidence: 0.99, recognized: true },
  });
  let next = 1;
  const commitment = (
    who: JournalVoice | null,
    to: JournalVoice | null,
    made: string,
    extra: Partial<JournalCommitment> = {},
  ): JournalCommitment => ({
    itemId: next++,
    markId: null,
    episodeId: 1,
    text: "envoyer le devis",
    voices: [me, marie, jean, takenForMe],
    edited: false,
    status: "open",
    stale: false,
    startMs: noon(made),
    citations: [],
    who,
    to,
    due: null,
    dueText: null,
    brief: null,
    doneHint: null,
    ...extra,
  });

  it("reads as its brief once written, unless the user wrote their own words", () => {
    const brief = {
      status: "written" as const,
      title: "Envoyer à {P2} le devis signé",
      context: null,
      citations: [
        { episodeId: 1, segmentId: 6, startMs: 0, endMs: 1, speaker: null, text: "Le devis ?" },
      ],
    };
    expect(commitmentWords(commitment(me, marie, "2026-11-09", { brief }))).toBe(brief.title);
    // Its hover and its way there show the sentences the brief rests on.
    const cited = [
      {
        episodeId: 1,
        segmentId: 7,
        startMs: 0,
        endMs: 1,
        speaker: null,
        text: "Tu as reçu le devis signé ?",
      },
    ];
    expect(
      commitmentCitations(
        commitment(me, marie, "2026-11-09", { brief: { ...brief, citations: cited } }),
      ),
    ).toEqual(cited);
    expect(
      commitmentWords(commitment(me, marie, "2026-11-09", { brief, edited: true, text: "Mien" })),
    ).toBe("Mien");
    expect(
      commitmentWords(
        commitment(me, marie, "2026-11-09", { brief: { ...brief, status: "unsaid", title: null } }),
      ),
    ).toBe("envoyer le devis");
  });

  it("puts today's point in order: late first, the longest waited first, whom things are open with", () => {
    const today = "2026-11-10";
    const late = commitment(me, jean, "2026-11-09", { due: "2026-11-08" });
    const soon = commitment(me, jean, "2026-11-09", { due: "2026-11-11" });
    const undated = commitment(me, marie, "2026-11-09");
    const owedOld = commitment(jean, me, "2026-11-03");
    const owedNew = commitment(marie, me, "2026-11-09");
    const point = thePoint([undated, soon, owedNew, late, owedOld], today);
    expect(point.todo).toEqual([late, soon, undated]);
    expect(point.waiting).toEqual([owedOld, owedNew]);
    // Only the people the user named: Marie here is a guess to confirm.
    expect(point.people).toEqual([["Jean", 3]]);
  });

  it("counts whole days waited, in the Mac's days", () => {
    expect(daysWaited(noon("2026-11-10"), "2026-11-10")).toBe(0);
    expect(daysWaited(noon("2026-11-03"), "2026-11-10")).toBe(7);
  });

  it("keeps the user's and those made to them, folds the others' and the old ones", () => {
    const today = "2026-11-10";
    const mine = commitment(me, jean, "2026-11-09");
    const toMe = commitment(jean, takenForMe, "2026-11-04");
    const others = commitment(marie, jean, "2026-11-09");
    const old = commitment(me, null, "2026-11-02");
    const oldButDue = commitment(me, null, "2026-11-01", { due: "2026-11-12" });
    const lateLong = commitment(jean, me, "2026-11-09", { due: "2026-11-02" });
    const corrected = commitment(marie, jean, "2026-11-09", { edited: true });
    const markAlone = commitment(null, null, "2026-11-08", { itemId: null, markId: 4 });
    const groups = commitmentGroups(
      [mine, toMe, others, old, oldButDue, lateLong, corrected, markAlone],
      today,
    );
    expect(groups.mine).toEqual([mine, toMe, oldButDue, corrected, markAlone]);
    expect(groups.older).toEqual([old, lateLong]);
    expect(groups.others).toEqual([others]);
  });
});

describe("the Commitments page's columns and people", () => {
  const me = voice("P1", 1, { self: true });
  let next = 100;
  const made = (who: JournalVoice | null, to: JournalVoice | null): JournalCommitment => ({
    itemId: next++,
    markId: null,
    episodeId: 1,
    text: "envoyer le devis",
    voices: [me, marie, jean],
    edited: false,
    status: "open",
    stale: false,
    startMs: 0,
    citations: [],
    who,
    to,
    due: null,
    dueText: null,
    brief: null,
    doneHint: null,
  });

  it("splits what the user has to do from what is owed to them", () => {
    const mine = made(me, marie);
    const owed = made(marie, me);
    const alone = made(me, null);
    const theirs = made(marie, jean);
    const sides = commitmentSides([mine, owed, alone, theirs]);
    expect(sides.owe).toEqual([mine, alone]);
    expect(sides.owed).toEqual([owed]);
    expect(sides.others).toEqual([theirs]);
  });

  it("keeps the commitments naming any of the people chosen, the user included", () => {
    const owed = made(jean, me);
    const theirs = made(marie, jean);
    expect(commitmentKeys(owed)).toEqual([SELF_KEY, "Jean"]);
    expect(namesAny(theirs, [])).toBe(true);
    expect(namesAny(theirs, ["Jean"])).toBe(true);
    expect(namesAny(theirs, [SELF_KEY])).toBe(false);
    expect(namesAny(owed, [SELF_KEY])).toBe(true);
  });
});

describe("a journal on its way", () => {
  it("is busy while asked for or being written, idle otherwise", () => {
    expect(journalBusy({ requested: true, writing: false })).toBe(true);
    expect(journalBusy({ requested: false, writing: true })).toBe(true);
    expect(journalBusy({ requested: false, writing: false })).toBe(false);
  });
});

describe("the journal's provider not answering", () => {
  it("names the provider that writes it, Codex as well as Claude (ADR 063)", () => {
    expect(journalPausedLine("codex")).toContain("Codex");
    expect(journalPausedLine("codex")).not.toContain("Claude");
    expect(journalPausedLine("claude")).toContain("Claude");
  });
});
