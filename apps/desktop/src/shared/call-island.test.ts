import type { ListeningStatus } from "@sondine/api";
import { describe, expect, it } from "vitest";
import {
  CARD_MAX_AGE_MS,
  followAnnotation,
  islandCard,
  islandView,
  type AnnotationNow,
  type CaptureView,
} from "./call-island";
import type { CallView } from "./call-menu";

const now = new Date(2026, 10, 25, 15, 0).getTime();

const listening = (patch: Partial<ListeningStatus> = {}): ListeningStatus => ({
  desired: "listening",
  effective: "listening",
  microphonePaused: false,
  systemAudioPaused: false,
  changedAtMs: now,
  pausedUntilMs: null,
  holds: [],
  callOffer: null,
  forCall: null,
  call: null,
  callEnded: null,
  pauseReminder: null,
  ...patch,
});

const DISCORD = { bundleId: "com.hnc.Discord", name: "Discord" };
const call = { callId: "a", ...DISCORD, sinceMs: now, episodeId: 31 };
const on: CaptureView = { mayRecord: true, paused: false, label: "À l’écoute" };
const off: CaptureView = { mayRecord: false, paused: true, label: "En pause" };

const people: CallView = {
  callId: 4,
  title: "Marie ?",
  people: [{ personId: 2, label: "Marie ?", monogram: "M", conversations: [], none: "Aucune" }],
  dismiss: "Masquer pour cet appel",
  openOnHover: true,
};

const view = (
  status: ListeningStatus | null,
  capture: CaptureView,
  with_: CallView | null = null,
  annotation: AnnotationNow | null = null,
) =>
  islandView({
    listening: status,
    capture,
    people: with_,
    card: status === null ? null : islandCard(status, "fr", now, new Set()),
    openOnHover: true,
    annotation,
    locale: "fr",
  });

describe("the island's view", () => {
  it("shows the call with its switch, its recording, and whom it may be with", () => {
    expect(view(listening({ call, callOffer: { kind: "skip", ...call } }), on, people)).toEqual({
      call: {
        callId: "a",
        bundleId: "com.hnc.Discord",
        title: "Appel Discord",
        detail: "À l’écoute",
        monogram: "D",
        on: true,
        toggle: "Écouter cet appel",
        announce: true,
        episode: { episodeId: 31, open: "Ouvrir", end: "Terminer" },
        mute: "Ne plus prévenir",
        consent: "Prévenez votre interlocuteur",
        annotation: null,
      },
      people: people.people,
      dismiss: { label: "Masquer les personnes", callId: 4 },
      card: null,
      openOnHover: true,
      context: {
        episodeId: 31,
        hint: "Déposez des fichiers ou ⌘V",
        release: "Relâchez pour ajouter à la conversation",
        adding: "Ajout à la conversation…",
      },
    });
  });

  it("shows the annotation filming or paused over its call, with Hex's controls (ADR 065)", () => {
    const filming: AnnotationNow = {
      episodeId: 31,
      state: "filming",
      sinceMs: now - 42_000,
      pen: false,
    };
    expect(view(listening({ call }), on, null, filming)?.call?.annotation).toEqual({
      state: "filming",
      since: now - 42_000,
      pen: false,
      title: "Annotation",
      pause: "En pause",
      penLabel: "Crayon",
      discard: "Supprimer l’annotation",
      confirm: "Supprimer ?",
    });
    // Another recording's annotation never shows over this call; nor without a call.
    expect(
      view(listening({ call: { ...call, episodeId: 32 } }), on, null, filming)?.call?.annotation,
    ).toBeNull();
    expect(view(listening(), on, people, filming)?.call).toBeNull();
    expect(
      islandView({
        listening: listening({ call }),
        capture: on,
        people: null,
        card: null,
        openOnHover: true,
        annotation: { ...filming, state: "paused", pen: true },
        locale: "en",
      })?.call?.annotation,
    ).toMatchObject({
      state: "paused",
      pen: true,
      pause: "Paused",
      penLabel: "Pen",
      confirm: "Delete?",
    });
  });

  it("follows the helper's state: one start per annotation, kept through its pauses", () => {
    const filming = followAnnotation(null, { state: "filming", pen: false }, 31, 1_000);
    expect(filming).toEqual({ episodeId: 31, state: "filming", sinceMs: 1_000, pen: false });
    const paused = followAnnotation(filming, { state: "paused", pen: false }, 31, 300_000);
    expect(paused).toEqual({ episodeId: 31, state: "paused", sinceMs: 1_000, pen: false });
    expect(followAnnotation(paused, { state: "filming", pen: true }, 31, 400_000)).toEqual({
      episodeId: 31,
      state: "filming",
      sinceMs: 1_000,
      pen: true,
    });
    // It ended (the buffer goes on, or nothing does), or the call has: nothing shows.
    expect(followAnnotation(paused, { state: "buffering", pen: false }, 31, 500_000)).toBeNull();
    expect(followAnnotation(paused, { state: "off", pen: false }, 31, 500_000)).toBeNull();
    expect(followAnnotation(paused, { state: "filming", pen: false }, null, 500_000)).toBeNull();
    // Another call's annotation starts its own time.
    expect(followAnnotation(paused, { state: "filming", pen: false }, 32, 600_000)?.sinceMs).toBe(
      600_000,
    );
  });

  it("takes files and ⌘V only for a recording of the call (ADR 053)", () => {
    // Listened to, nothing said yet: no conversation to add to.
    expect(view(listening({ call: { ...call, episodeId: null } }), on)?.context).toBeNull();
    // Paused after it was recorded: its recording still takes them.
    expect(view(listening({ call }), off)?.context?.episodeId).toBe(31);
    // Someone suggested without a call, or a card: nothing.
    expect(view(listening(), on, people)?.context).toBeNull();
    const callEnded = {
      callId: "a",
      ...DISCORD,
      endedAtMs: now - 10_000,
      recording: { episodeId: 31, durationMs: 60_000, open: true },
      restored: null,
    };
    expect(view(listening({ callEnded }), on)?.context).toBeNull();
  });

  it("follows what the capture does, never the request alone", () => {
    // Asked to pause, not confirmed: it may still record.
    const asked = {
      mayRecord: true,
      paused: false,
      label: "Pas encore en pause : écoute en cours",
    };
    expect(view(listening({ desired: "paused", call }), asked)?.call).toMatchObject({
      on: true,
      detail: "Pas encore en pause : écoute en cours",
    });
    expect(view(listening({ call }), off)?.call).toMatchObject({ on: false, detail: "En pause" });
    // Starting, held, unavailable: no switch that could lie; the people stay.
    const unknown = { mayRecord: false, paused: false, label: "Démarrage de la capture…" };
    expect(view(listening({ call }), unknown)).toBeNull();
    expect(view(listening({ call }), unknown, people)).toMatchObject({
      call: null,
      dismiss: { label: "Masquer pour cet appel", callId: 4 },
    });
  });

  it("says when the pause, or the listening, is for this call", () => {
    const answered = (kind: "listen" | "skip") =>
      listening({ call, forCall: { kind, ...DISCORD, sinceMs: now } });
    expect(view(answered("skip"), off)?.call?.detail).toBe("En pause le temps de l’appel");
    expect(view(answered("listen"), on)?.call?.detail).toBe("À l’écoute le temps de l’appel");
    // Not yet paused for it: what the capture does comes first.
    expect(view(answered("skip"), on)?.call?.detail).toBe("À l’écoute");
  });

  it("says what a call left once, then nothing", () => {
    const callEnded = {
      callId: "a",
      ...DISCORD,
      endedAtMs: now - 10_000,
      recording: { episodeId: 31, durationMs: 32 * 60_000, open: true },
      restored: "paused" as const,
    };
    const status = listening({ callEnded });
    expect(view(status, off)).toMatchObject({
      call: null,
      card: {
        title: "Appel Discord terminé",
        detail: "32 min enregistrées · De nouveau en pause",
        actions: [
          { action: "open-episode", label: "Ouvrir", episodeId: 31 },
          { action: "end-episode", label: "Terminer", episodeId: 31 },
        ],
      },
    });
    // Already ended by hand, or nothing recorded.
    expect(
      islandCard(
        listening({
          callEnded: { ...callEnded, recording: { ...callEnded.recording, open: false } },
        }),
        "fr",
        now,
        new Set(),
      )?.actions.map(({ action }) => action),
    ).toEqual(["open-episode"]);
    expect(
      islandCard(
        listening({ callEnded: { ...callEnded, recording: null, restored: "listening" } }),
        "fr",
        now,
        new Set(),
      ),
    ).toMatchObject({ detail: "Sondine écoute à nouveau", actions: [] });
    // Said, too late, or another call goes on.
    expect(islandCard(status, "fr", now, new Set([`ended:${callEnded.endedAtMs}`]))).toBeNull();
    expect(islandCard(status, "fr", now + CARD_MAX_AGE_MS, new Set())).toBeNull();
    expect(islandCard({ ...status, call }, "fr", now, new Set())).toBeNull();
  });

  it("says a forgotten pause, with the day when it is not today", () => {
    const at = (sinceMs: number) =>
      islandCard(listening({ pauseReminder: { sinceMs } }), "fr", now, new Set());
    expect(at(new Date(2026, 10, 25, 9, 12).getTime())).toMatchObject({
      title: "En pause depuis 9:12",
      actions: [{ action: "resume", label: "Reprendre l’écoute", episodeId: null }],
    });
    expect(at(new Date(2026, 10, 24, 18, 30).getTime())?.title).toBe("En pause depuis mardi 18:30");
  });
});
