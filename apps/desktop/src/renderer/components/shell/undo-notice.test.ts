import type { UndoPlace, UndoStep } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { sightOf, stepNotice, stepNoticeId } from "./undo-notice";

// What the window says after ⌘Z, on invented lines: a commitment checked,
// then undone by ⌘Z or by its notice's « Annuler ».

const NOW = Date.UTC(2026, 11, 10, 14, 0);
const line: UndoPlace = {
  kind: "line",
  episodeId: 3,
  commitment: true,
  text: "Envoyer le devis à {P2}",
  voices: [{ ref: "P2", name: "Jules", self: false, ordinal: 1, guess: null }],
  others: 0,
};
const changed = (step: number, outcome: "undone" | "redone"): UndoStep => ({
  outcome,
  action: "commitment-done",
  step,
  removed: [],
  kept: [],
  removedPeople: [],
  keptPeople: [],
  place: line,
});

describe("the notice after ⌘Z", () => {
  it("takes the place of the tick's own, so no « Annuler » is left that does nothing", () => {
    const notice = stepNotice("undo", changed(7, "undone"), NOW);
    expect(notice?.close).toBe(stepNoticeId(7));
    expect(notice?.title).toBe("Commitment unchecked");
    expect(notice?.description).toBe("“Envoyer le devis à Jules”");
    // ⇧⌘Z closes it too: the tick's notice no longer says what is.
    expect(stepNotice("redo", changed(7, "redone"), NOW)?.close).toBe(stepNoticeId(7));
  });

  it("closes nothing when nothing was undone", () => {
    expect(stepNotice("undo", { outcome: "nothing" }, NOW)).toBeNull();
    expect(
      stepNotice("undo", { outcome: "refused", action: "commitment-done", reason: "changed" }, NOW)
        ?.close,
    ).toBeNull();
    const elsewhere = stepNotice(
      "undo",
      {
        outcome: "elsewhere",
        action: "name",
        place: { kind: "person", personId: 2, name: "Camille", self: false },
      },
      NOW,
    );
    expect(elsewhere).toMatchObject({ close: null, show: { personId: 2 } });
    expect(elsewhere?.description).toContain("Camille");
  });
});

describe("what a screen shows", () => {
  it("sees the journal's lines on Today, the commitments and an episode", () => {
    expect(sightOf("/")).toEqual({ episodeIds: [], personIds: [], journal: true });
    expect(sightOf("/episode/12")).toEqual({ episodeIds: [12], personIds: [], journal: true });
    expect(sightOf("/people/4")).toEqual({ episodeIds: [], personIds: [4], journal: false });
    expect(sightOf("/settings/general")).toEqual({
      episodeIds: [],
      personIds: [],
      journal: false,
    });
  });
});
