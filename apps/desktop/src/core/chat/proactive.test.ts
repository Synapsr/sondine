import { join } from "node:path";
import type { ProactiveState } from "@sondine/api";
import type { OrganizedCommitment } from "@sondine/core/organize";
import { openDatabase, type OpenedDatabase } from "@sondine/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrationsDir, tempDataDir, type TempDataDir } from "../../../test/support";
import { makeProactive } from "./proactive";

// The agent that speaks first, on invented commitments: when it posts its
// note, how often, and that off leaves nothing of it.

const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 3, 6, 0);
const me = { self: true };
const them = { self: false };

let data: TempDataDir;
let db: OpenedDatabase;
let nowMs = START;
let commitments: OrganizedCommitment[] = [];
let reads = 0;
let announced: { day: string }[] = [];
/** Shifts the clock's day, as a time zone change or a clock set back would. */
let dayShift = 0;

const clock = (at: number) => {
  const date = new Date(at + dayShift * DAY);
  return { day: date.toISOString().slice(0, 10), hour: date.getUTCHours() };
};

const make = () =>
  makeProactive({
    db,
    commitments: async () => {
      reads += 1;
      return commitments;
    },
    clock,
    now: () => nowMs,
    announce: (note) => announced.push({ day: note.day }),
  });

beforeEach(() => {
  data = tempDataDir();
  db = openDatabase(join(data.dir, "sondine.db"), { migrationsFolder: migrationsDir });
  nowMs = START;
  reads = 0;
  announced = [];
  dayShift = 0;
  commitments = [
    { status: "open", due: "2026-12-03", startMs: START - DAY, who: me, to: them },
    { status: "open", due: null, startMs: START - 9 * DAY, who: them, to: me },
  ];
});

afterEach(() => {
  db.close();
  data.cleanup();
});

describe("the agent that speaks first", () => {
  it("says nothing while the user has not said yes, and reads nothing", async () => {
    const proactive = make();
    nowMs = START + 3 * 3_600_000;
    await proactive.check();
    expect(reads).toBe(0);
    expect((await first(proactive.watch())).note).toBeNull();
  });

  it("posts one note a day from 7 h, only when something is new", async () => {
    const proactive = make();
    await proactive.set({ enabled: true });
    // 6 h: too early, nothing read.
    expect(reads).toBe(0);
    nowMs = START + 3_600_000;
    await proactive.check();
    const posted = await first(proactive.watch());
    expect(posted.note).toEqual({
      day: "2026-12-03",
      postedAtMs: nowMs,
      read: false,
      counts: { today: 1, overdue: 0, waiting: 1 },
    });
    // The same day, one look only.
    nowMs += 3_600_000;
    await proactive.check();
    expect(reads).toBe(1);
    // Read: the dot goes.
    expect(proactive.read("2026-12-03").note?.read).toBe(true);
    // The next morning, the same wait and nothing due: nothing new, no note.
    commitments = [commitments[1] as OrganizedCommitment];
    nowMs = START + DAY + 3_600_000;
    await proactive.check();
    expect(reads).toBe(2);
    expect((await first(proactive.watch())).note?.day).toBe("2026-12-03");
  });

  it("leaves nothing of the note once off", async () => {
    nowMs = START + 3_600_000;
    const proactive = make();
    await proactive.set({ enabled: true, notify: true });
    expect((await first(proactive.watch())).note).not.toBeNull();
    const off = await proactive.set({ enabled: false });
    expect(off).toEqual({ enabled: false, notify: false, note: null });
  });
});

describe("review of #67", () => {
  it("never posts again for a day already passed when the clock goes back (P2)", async () => {
    nowMs = START + 3_600_000;
    let proactive = make();
    await proactive.set({ enabled: true });
    const third = (await first(proactive.watch())).note;
    expect(third?.day).toBe("2026-12-03");
    // Forward to the 4th, something new: its note.
    commitments.push({ status: "open", due: "2026-12-04", startMs: START, who: me, to: them });
    nowMs = START + DAY + 3_600_000;
    await proactive.check();
    expect((await first(proactive.watch())).note?.day).toBe("2026-12-04");
    // Back to the 3rd, after a restart: the note of the 4th stays, unread.
    nowMs = START + 3 * 3_600_000;
    proactive = make();
    await proactive.check();
    expect((await first(proactive.watch())).note).toMatchObject({ day: "2026-12-04", read: false });
    // A time zone a day behind, the same instant: nothing new is posted either.
    nowMs = START + DAY + 4 * 3_600_000;
    dayShift = -1;
    await proactive.check();
    expect((await first(proactive.watch())).note?.day).toBe("2026-12-04");
  });

  it("announces a note once, when it is posted, never again after a restart (P2)", async () => {
    nowMs = START + 3_600_000;
    let proactive = make();
    await proactive.set({ enabled: true, notify: true });
    expect(announced).toEqual([{ day: "2026-12-03" }]);
    nowMs += 60_000;
    proactive = make();
    await proactive.check();
    await proactive.set({ notify: true });
    expect(announced).toHaveLength(1);
  });

  it("keeps a note unread across a restart until it is read", async () => {
    nowMs = START + 3_600_000;
    let proactive = make();
    await proactive.set({ enabled: true });
    proactive = make();
    expect((await first(proactive.watch())).note?.read).toBe(false);
    proactive.read("2026-12-03");
    // Two windows read it: once is enough, the second changes nothing.
    expect(proactive.read("2026-12-03").note?.read).toBe(true);
    proactive = make();
    expect((await first(proactive.watch())).note?.read).toBe(true);
  });

  it("reads once when looks meet, and catches up after a sleep", async () => {
    const proactive = make();
    await proactive.set({ enabled: true });
    // Asleep from 6 h on the 3rd to 15 h on the 5th.
    nowMs = START + 2 * DAY + 9 * 3_600_000;
    await Promise.all([proactive.check(), proactive.check(), proactive.check()]);
    expect(reads).toBe(1);
    expect((await first(proactive.watch())).note?.day).toBe("2026-12-05");
  });
});

async function first(stream: AsyncGenerator<ProactiveState>): Promise<ProactiveState> {
  const next = await stream.next();
  await stream.return(undefined);
  if (next.done === true) throw new Error("the stream ended");
  return next.value;
}
