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

const clock = (at: number) => {
  const date = new Date(at);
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
  });

beforeEach(() => {
  data = tempDataDir();
  db = openDatabase(join(data.dir, "sondine.db"), { migrationsFolder: migrationsDir });
  nowMs = START;
  reads = 0;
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

async function first(stream: AsyncGenerator<ProactiveState>): Promise<ProactiveState> {
  const next = await stream.next();
  await stream.return(undefined);
  if (next.done === true) throw new Error("the stream ended");
  return next.value;
}
