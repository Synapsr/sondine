import { carryAiSettings, setChatChoice, setChatEnabled, setJournalChoice } from "@sondine/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempDb, type TempDb } from "../../../test/capture-fixture";
import { journalAwaitsYes, journalWriterOf } from "./journal-layer";

// Who writes the journal after an update (ADR 027, 028): a yes to the
// discussion alone, given before the journal went with it, sends nothing.

let temp: TempDb;
beforeEach(() => {
  temp = tempDb();
});
afterEach(() => temp.cleanup());

/** Settings as an earlier version left them. */
const before = (key: string, value: unknown) =>
  temp.db.client
    .prepare("INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, 1)")
    .run(key, JSON.stringify(value));

describe("who writes the journal after an update", () => {
  it("keeps it on this Mac for a discussion turned on before, until the user agrees again", () => {
    before("chat.enabled", true);
    before("journal.settings", { enabled: true, language: "fr", writer: "device" });
    setChatChoice(temp.db, { provider: "claude", model: "haiku", effort: null }, 2);
    carryAiSettings(temp.db, 2);
    expect(journalWriterOf(temp.db)).toBe("device");
    expect(journalAwaitsYes(temp.db)).toBe(true);
    // The user reads the new dialog and agrees.
    setChatEnabled(temp.db, true, 3);
    expect(journalWriterOf(temp.db)).toBe("claude");
    expect(journalAwaitsYes(temp.db)).toBe(false);
  });

  it("keeps Claude for whoever had chosen it for the journal before", () => {
    before("chat.enabled", true);
    before("journal.settings", { enabled: true, language: "fr", writer: "claude" });
    carryAiSettings(temp.db, 2);
    expect(journalWriterOf(temp.db)).toBe("claude");
    expect(journalAwaitsYes(temp.db)).toBe(false);
  });

  it("sends nothing without a yes in ai.consent, whatever else says Claude (ADR 063)", () => {
    before("chat.enabled", true);
    before("chat.consent", 2);
    before("journal.settings", { enabled: true, language: "fr", writer: "claude" });
    setJournalChoice(temp.db, { provider: "claude", model: "sonnet", effort: null }, 2);
    // Not carried yet: the old rows alone let nothing go.
    expect(journalWriterOf(temp.db)).toBe("device");
    carryAiSettings(temp.db, 3);
    expect(journalWriterOf(temp.db)).toBe("claude");
  });

  it("writes on this Mac while the discussion is off, and asks nothing then", () => {
    before("journal.settings", { enabled: true, language: "fr", writer: "claude" });
    expect(journalWriterOf(temp.db)).toBe("device");
    expect(journalAwaitsYes(temp.db)).toBe(false);
  });
});
