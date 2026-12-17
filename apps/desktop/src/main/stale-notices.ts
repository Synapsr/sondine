import { NOTICE_ID_PREFIX } from "./call-offer-notice";

// Notifications an earlier run left in Notification Center with nothing
// behind them any more: every call offer but the one going on, which shows
// again, and every « Votre journée » note 0.18 posted, a note withdrawn in
// 0.19 (ADR 027).

/** The id 0.18 gave a note's notification, followed by its day. */
export const WITHDRAWN_NOTE_PREFIX = "sondine-proactive-";

/** The delivered ids to remove at start; `currentOffer` is the offer's id still going on, if any. */
export function staleNotices(delivered: readonly string[], currentOffer: string | null): string[] {
  return delivered.filter(
    (id) =>
      (id.startsWith(NOTICE_ID_PREFIX) && id !== currentOffer) ||
      id.startsWith(WITHDRAWN_NOTE_PREFIX),
  );
}
