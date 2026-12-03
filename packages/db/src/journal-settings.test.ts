import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { journalSettings, setJournalSettings } from "./journal-settings";
import { tempDatabase, type TempDatabase } from "./test-helpers";

let temp: TempDatabase;
beforeEach(() => {
  temp = tempDatabase();
});
afterEach(() => temp.cleanup());

const stored = (value: unknown) =>
  temp.db.client
    .prepare("INSERT INTO settings (key, value, updated_at_ms) VALUES ('journal.settings', ?, 1)")
    .run(JSON.stringify(value));

describe("the journal's settings", () => {
  it("says once that the journal's Claude is now chosen in Agents, for whoever had chosen it", () => {
    stored({ enabled: true, language: "fr", writer: "device-checked" });
    expect(journalSettings(temp.db).writerMoved).toBe(true);
    // Another setting changed keeps the word until the user reads it.
    setJournalSettings(temp.db, { language: "en" }, 2);
    expect(journalSettings(temp.db).writerMoved).toBe(true);
    setJournalSettings(temp.db, { writerMoved: false }, 3);
    expect(journalSettings(temp.db)).toEqual({ enabled: true, language: "en", writerMoved: false });
  });

  it("says nothing to whoever kept this Mac", () => {
    stored({ enabled: true, language: "fr", writer: "device" });
    expect(journalSettings(temp.db).writerMoved).toBe(false);
  });
});
