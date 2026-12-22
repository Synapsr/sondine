import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  resolveWaitFor,
  setWaitFor,
  WAIT_FOR_ALL,
  WAIT_FOR_IN_USE,
  waitForChoices,
} from "./admission-rules";
import { t0, tempDatabase, type TempDatabase } from "./test-helpers";

let temp: TempDatabase;
beforeEach(() => {
  temp = tempDatabase();
});
afterEach(() => temp.cleanup());

const stored = (value: unknown) =>
  temp.db
    .statement("INSERT INTO settings (key, value, updated_at_ms) VALUES ('analysis.waitFor', ?, 0)")
    .run(JSON.stringify(value));

describe("what automatic transcription waits for (ADR 016, ADR 067)", () => {
  it("follows the engine while the user chose nothing", () => {
    expect(waitForChoices(temp.db)).toEqual({});
    expect(resolveWaitFor({}, WAIT_FOR_ALL)).toEqual({ power: true, idle: true, memory: true });
    expect(resolveWaitFor({}, WAIT_FOR_IN_USE)).toEqual({
      power: true,
      idle: false,
      memory: false,
    });
  });

  it("keeps each switch the user moved, and only those", () => {
    expect(setWaitFor(temp.db, "idle", true, t0)).toEqual({ idle: true });
    expect(setWaitFor(temp.db, "power", false, t0)).toEqual({ idle: true, power: false });
    expect(resolveWaitFor(waitForChoices(temp.db), WAIT_FOR_IN_USE)).toEqual({
      power: false,
      idle: true,
      memory: false,
    });
    // Turned back on, it stays a choice: DiCoW waits for idle as asked.
    setWaitFor(temp.db, "idle", false, t0);
    setWaitFor(temp.db, "idle", true, t0);
    expect(waitForChoices(temp.db)).toEqual({ idle: true, power: false });
  });

  it("reads a row from before 0.28 as the default, but for what was turned off", () => {
    // Every switch was written at each change: a `true` cannot be told from the default.
    stored({ power: true, idle: true, memory: false });
    expect(waitForChoices(temp.db)).toEqual({ memory: false });
    expect(resolveWaitFor(waitForChoices(temp.db), WAIT_FOR_IN_USE).idle).toBe(false);
    expect(resolveWaitFor(waitForChoices(temp.db), WAIT_FOR_ALL)).toEqual({
      power: true,
      idle: true,
      memory: false,
    });
    // The next change writes the new form, the old `false` kept as a choice.
    expect(setWaitFor(temp.db, "power", false, t0)).toEqual({ memory: false, power: false });
  });

  it("ignores what it cannot read", () => {
    stored({ v: 2, power: "yes", idle: null });
    expect(waitForChoices(temp.db)).toEqual({});
  });
});
