import type { ProactiveState } from "@sondine/api";
import { hasNews, NOTE_HOUR, organize, type OrganizedCommitment } from "@sondine/core/organize";
import { proactiveSettings, setProactiveSettings, type Database } from "@sondine/db";

// The agent that speaks first (ADR 027, amended 2026-12-03). Once a day, at
// the first look from 7 h, core reads the open commitments and posts
// « Votre journée » when something is new since the last note: a date that
// is today, a date passed since, something owed for a week. No model runs,
// nothing leaves the Mac, and the note keeps a day and two times: the window
// lays out its cards from the commitments when it shows them.

export interface ProactiveDeps {
  readonly db: Database;
  /** The open commitments of the last 30 days, as `journal.commitments` gives them. */
  readonly commitments: () => Promise<readonly OrganizedCommitment[]>;
  /** Today in the Mac's time zone, `YYYY-MM-DD`, and the local hour. */
  readonly clock: (nowMs: number) => { readonly day: string; readonly hour: number };
  readonly now?: () => number;
  readonly log?: (event: string, fields: Record<string, string | number | boolean>) => void;
}

export interface Proactive {
  watch(signal?: AbortSignal): AsyncGenerator<ProactiveState>;
  set(change: {
    readonly enabled?: boolean | undefined;
    readonly notify?: boolean | undefined;
  }): Promise<ProactiveState>;
  read(day: string): ProactiveState;
  /** Looks once if the day's look is due; the timer calls it, and turning it on. */
  check(): Promise<void>;
}

/** How often core looks whether the day's look is due: a date comparison, no read. */
export const CHECK_INTERVAL_MS = 10 * 60_000;

export function makeProactive(deps: ProactiveDeps): Proactive {
  const { db } = deps;
  const now = deps.now ?? Date.now;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const state = (): ProactiveState => {
    const row = proactiveSettings(db);
    return {
      enabled: row.enabled,
      notify: row.notify,
      note:
        !row.enabled || row.note === null
          ? null
          : {
              day: row.note.day,
              postedAtMs: row.note.postedAtMs,
              read: row.note.readAtMs !== null,
              counts: row.note.counts,
            },
    };
  };
  let checking: Promise<void> | null = null;

  const look = async () => {
    const row = proactiveSettings(db);
    const nowMs = now();
    const { day, hour } = deps.clock(nowMs);
    if (!row.enabled || hour < NOTE_HOUR || row.checkedDay === day) return;
    const started = performance.now();
    const lists = organize(await deps.commitments(), day, nowMs);
    const last = row.note === null ? null : { day: row.note.day, atMs: row.note.postedAtMs };
    const post = hasNews(lists, last);
    // Turned off while it read: nothing is posted.
    if (!proactiveSettings(db).enabled) return;
    setProactiveSettings(
      db,
      {
        checkedDay: day,
        ...(post
          ? {
              note: {
                day,
                postedAtMs: nowMs,
                readAtMs: null,
                counts: {
                  today: lists.today.length,
                  overdue: lists.overdue.length,
                  waiting: lists.waiting.length,
                },
              },
            }
          : {}),
      },
      nowMs,
    );
    deps.log?.("proactive.looked", {
      posted: post,
      today: lists.today.length,
      overdue: lists.overdue.length,
      waiting: lists.waiting.length,
      ms: Math.round(performance.now() - started),
    });
    if (post) changed();
  };

  return {
    async *watch(signal) {
      let dirty = true;
      let wake: (() => void) | null = null;
      const listener = () => {
        dirty = true;
        wake?.();
      };
      listeners.add(listener);
      const aborted = () => wake?.();
      signal?.addEventListener("abort", aborted);
      try {
        while (signal?.aborted !== true) {
          if (dirty) {
            dirty = false;
            yield state();
            continue;
          }
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = null;
        }
      } finally {
        listeners.delete(listener);
        signal?.removeEventListener("abort", aborted);
      }
    },
    async set(change) {
      const off = change.enabled === false;
      setProactiveSettings(
        db,
        {
          ...(change.enabled === undefined ? {} : { enabled: change.enabled }),
          ...(change.notify === undefined ? {} : { notify: change.notify }),
          // Off leaves nothing of the note; on looks again today.
          ...(off || change.enabled === true ? { checkedDay: null } : {}),
          ...(off ? { note: null, notify: false } : {}),
        },
        now(),
      );
      changed();
      if (change.enabled === true) await this.check();
      return state();
    },
    read(day) {
      const row = proactiveSettings(db);
      if (row.note !== null && row.note.day === day && row.note.readAtMs === null) {
        setProactiveSettings(db, { note: { ...row.note, readAtMs: now() } }, now());
        changed();
      }
      return state();
    },
    check() {
      // One look at a time: the timer and a switch turned on may meet.
      checking ??= look().finally(() => {
        checking = null;
      });
      return checking;
    },
  };
}
