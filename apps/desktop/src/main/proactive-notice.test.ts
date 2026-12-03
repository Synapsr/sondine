import type { ProactiveState } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { createProactiveNotice, noticeBody } from "./proactive-notice";

// « Votre journée » as a notification: shown when core announces it, gone once read.

const note = {
  day: "2026-12-03",
  postedAtMs: 1,
  read: false,
  counts: { today: 1, overdue: 2, waiting: 0 },
};
const on: ProactiveState = { enabled: true, notify: true, note };

function harness() {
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
  });
  return { notice, shown, opened: () => opened };
}

describe("the agent's note as a notification", () => {
  it("shows what core announces, and goes once read", () => {
    const { notice, shown } = harness();
    notice.update(on);
    expect(shown).toHaveLength(0);
    notice.announce(note);
    notice.update(on);
    expect(shown).toHaveLength(1);
    expect(shown[0]?.title).toBe("Votre journée");
    expect(shown[0]?.body).toBe("1 aujourd’hui · 2 en retard");
    notice.update({ ...on, note: { ...note, read: true } });
    expect(shown[0]?.closed).toBe(true);
  });

  it("says nothing after a restart: only core's announcement shows one (P2 of #67)", () => {
    // Main started again at 07:06 with the note of 07:05 still unread.
    const restarted = harness();
    restarted.notice.update(on);
    restarted.notice.update(on);
    expect(restarted.shown).toHaveLength(0);
  });

  it("goes when the notification is switched off", () => {
    const { notice, shown } = harness();
    notice.announce(note);
    notice.update({ ...on, notify: false });
    expect(shown[0]?.closed).toBe(true);
  });

  it("writes the counts in the window's language", () => {
    expect(noticeBody({ today: 0, overdue: 1, waiting: 3 }, "en")).toBe("1 late · 3 waiting");
  });
});
