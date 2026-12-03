import {
  carryAiSettings,
  setChatChoice,
  setChatEnabled,
  setJournalChoice,
  journalProviderOf,
  setProviderEnabled,
} from "@sondine/db";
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

  it("writes with the provider chosen for the journal, when this build drives it and it is on (ADR 063)", () => {
    before("journal.settings", { enabled: true, language: "fr", writer: "device" });
    setJournalChoice(temp.db, { provider: "codex", model: "gpt-5.5", effort: null }, 2);
    setProviderEnabled(temp.db, "codex", true, 3);
    expect(journalWriterOf(temp.db, ["claude", "codex"])).toBe("claude");
    // A build without it (a release): this Mac writes.
    expect(journalWriterOf(temp.db, ["claude"])).toBe("device");
    // Claude on does not make Codex's journal go: it follows Codex's own switch.
    setChatEnabled(temp.db, true, 4);
    setProviderEnabled(temp.db, "codex", false, 5);
    expect(journalWriterOf(temp.db, ["claude", "codex"])).toBe("device");
  });

  it("on a new install with Codex alone on and agreed to, writes with Codex before any choice (ADR 063)", () => {
    before("journal.settings", { enabled: true, language: "fr", writer: "device" });
    setProviderEnabled(temp.db, "codex", true, 2);
    // No journal choice yet: Claude was never on, so it is not the default.
    expect(journalWriterOf(temp.db, ["claude", "codex"])).toBe("claude");
    expect(journalProviderOf(temp.db, ["claude", "codex"])).toBe("codex");
    expect(journalAwaitsYes(temp.db, ["claude", "codex"])).toBe(false);
    // Claude turned on and agreed to as well: Claude first.
    setChatEnabled(temp.db, true, 3);
    expect(journalProviderOf(temp.db, ["claude", "codex"])).toBe("claude");
  });

  it("writes on this Mac while the discussion is off, and asks nothing then", () => {
    before("journal.settings", { enabled: true, language: "fr", writer: "claude" });
    expect(journalWriterOf(temp.db)).toBe("device");
    expect(journalAwaitsYes(temp.db)).toBe(false);
  });
});
