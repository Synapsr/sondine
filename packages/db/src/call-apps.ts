import type { EpisodeApp } from "./episode-sources";

// Apple's calls as the user knows them (ADR 036). An iPhone call taken on the
// Mac runs in system processes (`callservicesd`, `avconferenced`) and maybe
// the Phone app; a FaceTime call in `avconferenced` and the FaceTime app. The
// helper says one of them per call; Sondine names the call after the app and
// shows that app's icon, never a daemon's name. « iPhone » and « FaceTime »
// read the same in French and English; the sentences around them are
// translated.

const IPHONE: EpisodeApp = { bundleId: "com.apple.mobilephone", name: "iPhone" };
const FACETIME: EpisodeApp = { bundleId: "com.apple.FaceTime", name: "FaceTime" };

const SHOWN: ReadonlyMap<string, EpisodeApp> = new Map([
  ["com.apple.TelephonyUtilities", IPHONE],
  ["com.apple.mobilephone", IPHONE],
  ["com.apple.avconferenced", FACETIME],
  ["com.apple.FaceTime", FACETIME],
]);

/** The app an Apple call process is shown as; null for any other app. */
export function shownCallApp(bundleId: string): EpisodeApp | null {
  return SHOWN.get(bundleId) ?? null;
}

/**
 * The apps of one conversation (shown IDs) with Apple's calls as one: an
 * iPhone call whose processes said FaceTime too is the iPhone's. Two Apple
 * calls at once are one call for the helper too (ADR 036).
 */
export function oneAppleCall(bundleIds: readonly string[]): string[] {
  if (!bundleIds.includes(IPHONE.bundleId)) return [...bundleIds];
  return bundleIds.map((id) => (id === FACETIME.bundleId ? IPHONE.bundleId : id));
}

/**
 * The bundle IDs that may carry the same call as `bundleId`: all of Apple's
 * call processes for one of them (the call's id and its audio's may differ),
 * else the app alone.
 */
export function callAppGroup(bundleId: string): readonly string[] {
  return SHOWN.has(bundleId) ? [...SHOWN.keys()] : [bundleId];
}
