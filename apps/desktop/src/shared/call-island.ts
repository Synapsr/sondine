import type { Status } from "@sondine/api";
import { durationParts } from "../renderer/lib/time";
import { m } from "../renderer/paraglide/messages.js";
import { monogram, type CallPersonView, type CallView } from "./call-menu";
import { pauseEndLabel } from "./timed-pause";

// The island beside the notch (ADR 025, ADR 036), as one view: the call going
// on with its switch, whom it may be with, what may be done with its
// recording, files and ⌘V for it (ADR 053); or, with no call, a card (the call that has just ended, a pause
// forgotten). Made here with every word translated. Environment-free, so it is
// tested in Node. While the call's annotation films or waits paused (ADR 065),
// the call carries it, with Hex's capsule controls.

/** The annotation main's helper says it films or keeps paused, for the call recorded. */
export interface AnnotationNow {
  /** The recording it is made in. */
  readonly episodeId: number;
  readonly state: "filming" | "paused";
  /** When main first heard it film, in ms since the epoch: the island counts from it. */
  readonly sinceMs: number;
  readonly pen: boolean;
}

/**
 * What the annotation is after the helper's `state`: only filming or paused
 * shows; the same call's annotation keeps its start through its pauses, and
 * one after `buffering` or `off` starts again.
 */
export function followAnnotation(
  previous: AnnotationNow | null,
  event: { readonly state: "off" | "buffering" | "filming" | "paused"; readonly pen: boolean },
  /** The call recorded now; null when none is. */
  episodeId: number | null,
  nowMs: number,
): AnnotationNow | null {
  if (episodeId === null || (event.state !== "filming" && event.state !== "paused")) return null;
  const sinceMs = previous?.episodeId === episodeId ? previous.sinceMs : nowMs;
  return { episodeId, state: event.state, sinceMs, pen: event.pen };
}

/** The annotation over the call, with its words. */
export interface IslandAnnotation {
  readonly state: "filming" | "paused";
  readonly since: number;
  readonly pen: boolean;
  /** « Annotation », said with the time for VoiceOver. */
  readonly title: string;
  /** « En pause ». */
  readonly pause: string;
  /** « Crayon ». */
  readonly penLabel: string;
  /** « Supprimer l’annotation », ✕ for VoiceOver. */
  readonly discard: string;
  /** « Supprimer ? », what ✕ becomes for a moment. */
  readonly confirm: string;
}

export interface IslandCall {
  /** Core's id of the call, the same while it goes on. */
  readonly callId: string;
  readonly bundleId: string;
  readonly title: string;
  readonly detail: string;
  readonly monogram: string;
  /** Sondine may be recording it: the switch, and the dot beside the notch. */
  readonly on: boolean;
  readonly toggle: string;
  /** Core offers it: it is said once. */
  readonly announce: boolean;
  readonly episode: {
    readonly episodeId: number;
    readonly open: string;
    readonly end: string;
  } | null;
  readonly mute: string;
  /**
   * « Prévenez votre interlocuteur », while Sondine may record the call: the
   * law asks the user to tell the other side (code pénal, art. 226-1; ADR 012,
   * ADR 036). A line of the grown and open island, never said on its own.
   */
  readonly consent: string | null;
  /** The annotation filming or paused in its recording (ADR 065); null otherwise. */
  readonly annotation: IslandAnnotation | null;
}

export interface IslandCardAction {
  readonly action: "open-episode" | "end-episode" | "resume";
  readonly label: string;
  readonly episodeId: number | null;
}

export interface IslandCard {
  readonly key: string;
  /** The app whose icon it shows; null for none. */
  readonly bundleId: string | null;
  readonly title: string;
  readonly detail: string;
  readonly monogram: string | null;
  readonly actions: readonly IslandCardAction[];
}

/**
 * The island takes files dropped on it, and ⌘V while the pointer rests on it,
 * for the call's recording (ADR 053): what it says.
 */
export interface IslandContext {
  /** The conversation they go to: the call's recording. */
  readonly episodeId: number;
  readonly hint: string;
  readonly release: string;
  readonly adding: string;
}

export interface IslandView {
  readonly call: IslandCall | null;
  readonly people: readonly CallPersonView[];
  /** Hides the people for this call; null without any. */
  readonly dismiss: { readonly label: string; readonly callId: number } | null;
  readonly card: IslandCard | null;
  readonly openOnHover: boolean;
  /** Null without a recording of the call to add to. */
  readonly context: IslandContext | null;
}

/** What the capture does now, as the menu bar says it. */
export interface CaptureView {
  /** Audio may be recorded: what the helper confirmed, never the request alone. */
  readonly mayRecord: boolean;
  /** Paused, and confirmed. */
  readonly paused: boolean;
  readonly label: string;
}

type Listening = Status["listening"];

/** A card is said at most this long after what it says. */
export const CARD_MAX_AGE_MS = 60_000;

function islandCall(
  listening: Listening,
  capture: CaptureView,
  annotation: AnnotationNow | null,
  locale: "en" | "fr",
): IslandCall | null {
  const { call, forCall, callOffer } = listening;
  // Neither listening nor paused for sure: no switch that could lie.
  if (call === null || capture.mayRecord === capture.paused) return null;
  const options = { locale };
  const detail =
    forCall?.kind === "skip" && capture.paused
      ? m.call_island_skipping({}, options)
      : forCall?.kind === "listen" && capture.mayRecord
        ? m.call_island_for_call({}, options)
        : capture.label;
  return {
    callId: call.callId,
    bundleId: call.bundleId,
    title: m.call_notice_body({ app: call.name }, options),
    detail,
    monogram: monogram(call.name, locale),
    on: capture.mayRecord,
    toggle: m.call_offer_listen({}, options),
    announce: callOffer?.callId === call.callId,
    episode:
      call.episodeId === null
        ? null
        : {
            episodeId: call.episodeId,
            open: m.call_island_open({}, options),
            end: m.episode_end({}, options),
          },
    mute: m.call_island_mute({}, options),
    consent: capture.mayRecord ? m.call_island_consent({}, options) : null,
    // Only the annotation of this call's recording: a helper's last word about another one stays out.
    annotation:
      annotation === null || annotation.episodeId !== call.episodeId
        ? null
        : {
            state: annotation.state,
            since: annotation.sinceMs,
            pen: annotation.pen,
            title: m.call_island_annotation({}, options),
            pause: m.call_island_annotation_paused({}, options),
            penLabel: m.call_island_annotation_pen({}, options),
            discard: m.call_island_annotation_discard({}, options),
            confirm: m.call_island_annotation_confirm({}, options),
          },
  };
}

function durationLabel(ms: number, locale: "en" | "fr"): string {
  const options = { locale };
  const parts = durationParts(ms);
  switch (parts.unit) {
    case "seconds":
      return m.duration_seconds({ seconds: String(parts.seconds) }, options);
    case "minutes":
      return m.duration_minutes({ minutes: String(parts.minutes) }, options);
    case "hours":
      return m.duration_hours(
        { hours: String(parts.hours), minutes: String(parts.minutes).padStart(2, "0") },
        options,
      );
  }
}

/** The call that has just ended, or the pause forgotten; null when there is nothing to say. */
export function islandCard(
  listening: Listening,
  locale: "en" | "fr",
  nowMs: number,
  /** The cards already said. */
  done: ReadonlySet<string>,
): IslandCard | null {
  const options = { locale };
  const ended = listening.callEnded;
  if (ended !== null && listening.call === null && nowMs - ended.endedAtMs < CARD_MAX_AGE_MS) {
    const key = `ended:${ended.endedAtMs}`;
    if (!done.has(key)) {
      const { recording, restored } = ended;
      const recorded =
        recording === null
          ? null
          : m.call_ended_recorded(
              { duration: durationLabel(recording.durationMs, locale) },
              options,
            );
      const back =
        restored === null
          ? null
          : restored === "paused"
            ? m.call_ended_paused({}, options)
            : m.call_ended_listening({}, options);
      return {
        key,
        bundleId: ended.bundleId,
        title: m.call_ended_title({ app: ended.name }, options),
        detail: [recorded, back].filter((part) => part !== null).join(" · "),
        monogram: monogram(ended.name, locale),
        actions:
          recording === null
            ? []
            : [
                {
                  action: "open-episode" as const,
                  label: m.call_island_open({}, options),
                  episodeId: recording.episodeId,
                },
                ...(recording.open
                  ? [
                      {
                        action: "end-episode" as const,
                        label: m.episode_end({}, options),
                        episodeId: recording.episodeId,
                      },
                    ]
                  : []),
              ],
      };
    }
  }
  const reminder = listening.pauseReminder;
  if (reminder === null || listening.call !== null) return null;
  const key = `paused:${reminder.sinceMs}`;
  if (done.has(key)) return null;
  return {
    key,
    bundleId: null,
    title: m.pause_reminder_title(
      { when: pauseEndLabel(reminder.sinceMs, nowMs, locale) },
      options,
    ),
    detail: m.pause_reminder_detail({}, options),
    monogram: null,
    actions: [{ action: "resume", label: m.tray_resume({}, options), episodeId: null }],
  };
}

/** What the island shows; null hides it. */
export function islandView(input: {
  readonly listening: Listening | null;
  readonly capture: CaptureView;
  /** Whom the call may be with (ADR 025). */
  readonly people: CallView | null;
  readonly card: IslandCard | null;
  readonly openOnHover: boolean;
  /** The annotation the helper says it films or keeps paused (ADR 065). */
  readonly annotation: AnnotationNow | null;
  readonly locale: "en" | "fr";
}): IslandView | null {
  const { listening, people, openOnHover } = input;
  const call =
    listening === null
      ? null
      : islandCall(listening, input.capture, input.annotation, input.locale);
  if (call === null && people === null && input.card === null) return null;
  // A card waits for nobody: it shows when no call does.
  const card = call === null ? input.card : null;
  const shown = card === null ? people : null;
  return {
    call,
    people: shown?.people ?? [],
    dismiss:
      shown === null
        ? null
        : {
            // Beside the call's own rows, it says what it hides.
            label:
              call === null
                ? shown.dismiss
                : m.call_island_hide_people({}, { locale: input.locale }),
            callId: shown.callId,
          },
    card,
    openOnHover,
    context: islandContext(call, input.locale),
  };
}

/** Files and ⌘V go to the call's recording; without one, nothing would take them. */
function islandContext(call: IslandCall | null, locale: "en" | "fr"): IslandContext | null {
  const episode = call?.episode ?? null;
  if (episode === null) return null;
  const options = { locale };
  return {
    episodeId: episode.episodeId,
    hint: m.notch_context_hint({}, options),
    release: m.notch_context_release({}, options),
    adding: m.notch_context_adding({}, options),
  };
}
