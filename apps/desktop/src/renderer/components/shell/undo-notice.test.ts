import type { UndoPlace, UndoStep } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { UndoLedger, sightOf, stepNotice, stepNoticeId } from "./undo-notice";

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

  it("closes the step's own notice when the step is refused, and nothing when nothing was done", () => {
    expect(stepNotice("undo", { outcome: "nothing" }, NOW)).toBeNull();
    // Its line changed since: the step left the history, its « Annuler » would do nothing.
    expect(
      stepNotice(
        "undo",
        { outcome: "refused", action: "commitment-done", step: 7, reason: "changed" },
        NOW,
      )?.close,
    ).toBe(stepNoticeId(7));
    const elsewhere = stepNotice(
      "undo",
      {
        outcome: "elsewhere",
        action: "name",
        step: 4,
        place: { kind: "person", personId: 2, name: "Camille", self: false },
      },
      NOW,
    );
    expect(elsewhere).toMatchObject({ close: null, show: { personId: 2 } });
    expect(elsewhere?.description).toContain("Camille");
  });
});

describe("the window's ledger of steps", () => {
  it("never shows a tick's notice once ⌘Z undid the tick first", () => {
    const ledger = new UndoLedger();
    ledger.settle(changed(7, "undone"));
    expect(ledger.settled(7)).toBe(true);
    ledger.settle(changed(7, "redone"));
    expect(ledger.settled(7)).toBe(false);
  });

  it("lets a second ⌘Z undo only the step the first one named, while its notice shows", () => {
    const ledger = new UndoLedger();
    ledger.name("undo", 4);
    expect(ledger.take("redo")).toBeNull();
    ledger.name("undo", 4);
    expect(ledger.take("undo")).toBe(4);
    expect(ledger.take("undo")).toBeNull();
    // Its notice closed: a later ⌘Z looks again from what the screen shows.
    ledger.name("undo", 4);
    ledger.unname(4);
    expect(ledger.take("undo")).toBeNull();
    // Undone meanwhile by its own « Annuler »: the naming goes with it.
    ledger.name("undo", 4);
    expect(ledger.settle(changed(4, "undone"))).toBe(true);
    expect(ledger.take("undo")).toBeNull();
  });
});

describe("what a screen shows", () => {
  it("sees every journal line on Today and the commitments, an episode's own on its page", () => {
    expect(sightOf("/")).toEqual({ episodeIds: [], personIds: [], journal: true });
    expect(sightOf("/commitments")).toMatchObject({ journal: true });
    // Another episode's old tick is not in sight here: core matches by episode.
    expect(sightOf("/episode/12")).toEqual({ episodeIds: [12], personIds: [], journal: false });
    expect(sightOf("/people/4")).toEqual({ episodeIds: [], personIds: [4], journal: false });
    expect(sightOf("/settings/general")).toEqual({
      episodeIds: [],
      personIds: [],
      journal: false,
    });
  });
});
