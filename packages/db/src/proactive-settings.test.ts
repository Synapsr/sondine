import { afterEach, describe, expect, it } from "vitest";
import { proactiveSettings, setProactiveSettings } from "./proactive-settings";
import { tempDatabase, type TempDatabase } from "./test-helpers";

let temp: TempDatabase | null = null;
afterEach(() => {
  temp?.cleanup();
  temp = null;
});

describe("the agent that speaks first", () => {
  it("is off until the user says yes, and keeps a note as a day and two times", () => {
    temp = tempDatabase();
    const { db } = temp;
    expect(proactiveSettings(db)).toEqual({
      enabled: false,
      notify: false,
      checkedDay: null,
      note: null,
    });
    setProactiveSettings(db, { enabled: true }, 1);
    setProactiveSettings(
      db,
      {
        checkedDay: "2026-12-03",
        note: {
          day: "2026-12-03",
          postedAtMs: 5,
          readAtMs: null,
          counts: { today: 1, overdue: 2, waiting: 0 },
        },
      },
      5,
    );
    expect(proactiveSettings(temp.reopen())).toEqual({
      enabled: true,
      notify: false,
      checkedDay: "2026-12-03",
      note: {
        day: "2026-12-03",
        postedAtMs: 5,
        readAtMs: null,
        counts: { today: 1, overdue: 2, waiting: 0 },
      },
    });
  });

  it("reads a value it does not know as off", () => {
    temp = tempDatabase();
    temp.db
      .statement("INSERT INTO settings (key, value, updated_at_ms) VALUES (?, ?, 1)")
      .run("chat.proactive", JSON.stringify({ enabled: "yes", note: { day: "today" } }));
    expect(proactiveSettings(temp.db)).toEqual({
      enabled: false,
      notify: false,
      checkedDay: null,
      note: null,
    });
  });
});
