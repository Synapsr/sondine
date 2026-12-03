import type { ProactiveState } from "@sondine/api";
import type { Language } from "../shared/language";
import { m } from "../renderer/paraglide/messages.js";

// « Votre journée » as a macOS notification (ADR 027, amended 2026-12-03),
// only when the user asked for it under « Voulez-vous que l'agent vous parle
// le premier ? », and within what macOS lets through (the permission Settings
// shows). Core says when (`proactive-note`), once, as it posts the note, so a
// restart of either process never says it again; a note still unread at a
// later launch has the dot on « Demander ». Read, turned off, or the
// notification switched off, it goes. A click opens the window.

export interface ProactiveNotification {
  onClick(listener: () => void): void;
  show(): void;
  close(): void;
}

export interface ProactiveNoticeDeps {
  readonly supported: () => boolean;
  readonly create: (options: {
    readonly id: string;
    readonly title: string;
    readonly body: string;
  }) => ProactiveNotification;
  readonly locale: () => Language;
  readonly open: () => void;
}

export interface ProactiveCounts {
  readonly today: number;
  readonly overdue: number;
  readonly waiting: number;
}

const count = (value: number) => ({ count: String(value) });

export function noticeBody(counts: ProactiveCounts, locale: Language): string {
  return [
    counts.today > 0 ? m.proactive_count_today(count(counts.today), { locale }) : null,
    counts.overdue > 0 ? m.proactive_count_overdue(count(counts.overdue), { locale }) : null,
    counts.waiting > 0 ? m.proactive_count_waiting(count(counts.waiting), { locale }) : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

export function createProactiveNotice(deps: ProactiveNoticeDeps) {
  let shown: { readonly day: string; readonly notification: ProactiveNotification } | null = null;
  const withdraw = () => {
    shown?.notification.close();
    shown = null;
  };
  return {
    /** Core just posted a note the user wants to hear of. */
    announce(note: { readonly day: string; readonly counts: ProactiveCounts }): void {
      if (!deps.supported()) return;
      withdraw();
      const locale = deps.locale();
      const notification = deps.create({
        id: `sondine-proactive-${note.day}`,
        title: m.proactive_title({}, { locale }),
        body: noticeBody(note.counts, locale),
      });
      notification.onClick(() => deps.open());
      notification.show();
      shown = { day: note.day, notification };
    },
    /** Core's latest state; null while core is down. The notification goes once it no longer stands. */
    update(state: ProactiveState | null): void {
      if (state === null || shown === null) return;
      const note = state.note;
      if (!state.enabled || !state.notify || note === null || note.read || note.day !== shown.day) {
        withdraw();
      }
    },
  };
}
