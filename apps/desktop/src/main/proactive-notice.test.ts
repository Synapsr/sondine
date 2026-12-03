import type { ProactiveState } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { createProactiveNotice, NOTICE_FRESH_MS, noticeBody } from "./proactive-notice";

// « Votre journée » as a notification: once per note, only when asked, gone once read.

const NOW = Date.UTC(2026, 11, 3, 7, 5);
const note = {
  day: "2026-12-03",
  postedAtMs: NOW,
  read: false,
  counts: { today: 1, overdue: 2, waiting: 0 },
};
const on: ProactiveState = { enabled: true, notify: true, note };

function harness(now = NOW) {
  const shown: { id: string; title: string; body: string; closed: boolean }[] = [];
  let opened = 0;
  const notice = createProactiveNotice({
    supported: () => true,
    create: (options) => {
      const entry = { ...options, closed: false };
      shown.push(entry);
      return {
        onClick: (listener) => {
          listener();
        },
        show: () => {},
        close: () => {
          entry.closed = true;
        },
      };
    },
    locale: () => "fr",
    open: () => {
      opened += 1;
    },
    now: () => now,
  });
  return { notice, shown, opened: () => opened };
}

describe("the agent's note as a notification", () => {
  it("shows once per note, and goes once read", () => {
    const { notice, shown } = harness();
    notice.update(on);
    notice.update(on);
    expect(shown).toHaveLength(1);
    expect(shown[0]?.title).toBe("Votre journée");
    expect(shown[0]?.body).toBe("1 aujourd’hui · 2 en retard");
    notice.update({ ...on, note: { ...note, read: true } });
    expect(shown[0]?.closed).toBe(true);
  });

  it("says nothing unless asked, nor for a note posted while main was away", () => {
    const quiet = harness();
    quiet.notice.update({ ...on, notify: false });
    expect(quiet.shown).toHaveLength(0);
    const late = harness(NOW + NOTICE_FRESH_MS + 1);
    late.notice.update(on);
    expect(late.shown).toHaveLength(0);
  });

  it("writes the counts in the window's language", () => {
    expect(noticeBody({ today: 0, overdue: 1, waiting: 3 }, "en")).toBe("1 late · 3 waiting");
  });
});
