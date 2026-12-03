import type { ProactiveState } from "@sondine/api";
import type { Language } from "../shared/language";
import { m } from "../renderer/paraglide/messages.js";

// « Votre journée » as a macOS notification (ADR 027, amended 2026-12-03),
// only when the user asked for it under « Voulez-vous que l'agent vous parle
// le premier ? », and within what macOS lets through (the permission Settings
// shows). Once per note, only just after it is posted: a later launch with a
// note still unread says nothing, the dot on « Demander » does. Read, the
// notification goes. A click opens the window.

/** A note older than this is not announced: it was posted while main was not listening. */
export const NOTICE_FRESH_MS = 15 * 60_000;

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
  readonly now?: () => number;
}

const count = (value: number) => ({ count: String(value) });

export function noticeBody(
  counts: { today: number; overdue: number; waiting: number },
  locale: Language,
): string {
  return [
    counts.today > 0 ? m.proactive_count_today(count(counts.today), { locale }) : null,
    counts.overdue > 0 ? m.proactive_count_overdue(count(counts.overdue), { locale }) : null,
    counts.waiting > 0 ? m.proactive_count_waiting(count(counts.waiting), { locale }) : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

export function createProactiveNotice(deps: ProactiveNoticeDeps) {
  const now = deps.now ?? Date.now;
  /** The notes already announced, by the time they were posted. */
  const announced = new Set<number>();
  let shown: { readonly postedAtMs: number; readonly notification: ProactiveNotification } | null =
    null;
  const withdraw = () => {
    shown?.notification.close();
    shown = null;
  };
  return {
    /** Core's latest state; null while core is down. */
    update(state: ProactiveState | null): void {
      const note = state?.note ?? null;
      if (state === null || note === null || note.read || !state.enabled || !state.notify) {
        if (state !== null) withdraw();
        return;
      }
      if (announced.has(note.postedAtMs)) return;
      announced.add(note.postedAtMs);
      if (now() - note.postedAtMs > NOTICE_FRESH_MS || !deps.supported()) return;
      withdraw();
      const locale = deps.locale();
      const notification = deps.create({
        id: `sondine-proactive-${note.day}`,
        title: m.proactive_title({}, { locale }),
        body: noticeBody(note.counts, locale),
      });
      notification.onClick(() => deps.open());
      notification.show();
      shown = { postedAtMs: note.postedAtMs, notification };
    },
  };
}
