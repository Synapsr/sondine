import type { UndoAction, UndoPlace, UndoSight, UndoStep } from "@sondine/api";
import type { EditCommand } from "../../../shared/bridge";
import { dayOf } from "../../lib/day";
import { dayAndTime } from "../../lib/labels";
import { m } from "../../paraglide/messages.js";
import { journalReading } from "../journal/journal-view";

// What the window says of a ⌘Z step (ADR 017): what was undone and where,
// an edit named elsewhere, and which notice of the step's own gives way.

const DONE: Record<EditCommand, Record<UndoAction, () => string>> = {
  undo: {
    split: m.undo_split,
    merge: m.undo_merge,
    kind: m.undo_kind,
    text: m.undo_text,
    name: m.undo_name,
    refusal: m.undo_refusal,
    "people-merge": m.undo_people_merge,
    profile: m.undo_profile,
    context: m.undo_context,
    "voice-merge": m.undo_voice_merge,
    end: m.undo_end,
    "commitment-done": m.undo_commitment_done,
    "commitment-open": m.undo_commitment_open,
    "commitment-dismiss": m.undo_commitment_dismiss,
    "line-dismiss": m.undo_line_dismiss,
    "journal-text": m.undo_text,
    "journal-due": m.undo_journal_due,
    "done-decline": m.undo_refusal,
  },
  redo: {
    split: m.redo_split,
    merge: m.redo_merge,
    kind: m.redo_kind,
    text: m.redo_text,
    name: m.redo_name,
    refusal: m.redo_refusal,
    "people-merge": m.redo_people_merge,
    profile: m.redo_profile,
    context: m.redo_context,
    "voice-merge": m.redo_voice_merge,
    end: m.redo_end,
    "commitment-done": m.redo_commitment_done,
    "commitment-open": m.redo_commitment_open,
    "commitment-dismiss": m.redo_commitment_dismiss,
    "line-dismiss": m.redo_line_dismiss,
    "journal-text": m.redo_text,
    "journal-due": m.redo_journal_due,
    "done-decline": m.redo_refusal,
  },
};

/** What an edit is, to name it before it is undone elsewhere. */
const WHAT: Record<UndoAction, () => string> = {
  split: m.undo_what_split,
  merge: m.undo_what_merge,
  kind: m.undo_what_kind,
  text: m.undo_what_text,
  name: m.undo_what_name,
  refusal: m.undo_what_refusal,
  "people-merge": m.undo_what_people_merge,
  profile: m.undo_what_profile,
  context: m.undo_what_context,
  "voice-merge": m.undo_what_voice_merge,
  end: m.undo_what_end,
  "commitment-done": m.undo_what_commitment_done,
  "commitment-open": m.undo_what_commitment_open,
  "commitment-dismiss": m.undo_what_commitment_dismiss,
  "line-dismiss": m.undo_what_line_dismiss,
  "journal-text": m.undo_what_journal_text,
  "journal-due": m.undo_what_journal_due,
  "done-decline": m.undo_what_done_decline,
};

/** How long a notice of an edit, or of one elsewhere, stays: a second ⌘Z counts while it shows. */
export const UNDO_NOTICE_MS = 8000;

export const EPISODE_PATH = /^\/episode\/(\d+)/u;
export const PERSON_PATH = /^\/people\/(\d+)/u;
/** Screens that show journal lines or commitments. */
const JOURNAL_PATHS = new Set(["/", "/journal", "/commitments"]);

/** What a screen shows, for core to tell an edit in sight from one elsewhere. */
export function sightOf(pathname: string): UndoSight {
  const episode = EPISODE_PATH.exec(pathname)?.[1];
  const person = PERSON_PATH.exec(pathname)?.[1];
  return {
    episodeIds: episode === undefined ? [] : [Number(episode)],
    personIds: person === undefined ? [] : [Number(person)],
    // An episode's page lists its commitments too.
    journal: JOURNAL_PATHS.has(pathname) || episode !== undefined,
  };
}

/** Where an edit was, in a few words: the line, the conversation, the person. */
export function placeLabel(place: UndoPlace, nowMs: number): string | null {
  if (place === null) return null;
  switch (place.kind) {
    case "line": {
      const text = journalReading(place.text, place.voices);
      return place.others === 0
        ? m.undo_place_line({ text })
        : m.undo_place_others({ text, count: place.others });
    }
    case "episode":
      return m.undo_place_episode({ when: dayAndTime(place.startedAtMs, dayOf(nowMs)) });
    case "person":
      return place.self ? m.voice_self() : place.name;
  }
}

/** The notice that offers « Annuler » for one step: it closes once the step is undone or redone. */
export const stepNoticeId = (step: number) => `undo-step-${step}`;

/** What the window says after ⌘Z or ⇧⌘Z: the notice it shows, and the one it closes. */
export interface StepNotice {
  /** A notice of this step still offering « Annuler », now out of date. */
  readonly close: string | null;
  readonly title: string;
  readonly description: string | null;
  /** « Voir », to where an edit elsewhere was. */
  readonly show: UndoPlace;
}

export function stepNotice(command: EditCommand, step: UndoStep, nowMs: number): StepNotice | null {
  if (step.outcome === "nothing") return null;
  if (step.outcome === "refused") {
    const changed = step.reason === "changed";
    return {
      close: null,
      title:
        command === "undo"
          ? changed
            ? m.undo_changed()
            : m.undo_impossible()
          : changed
            ? m.redo_changed()
            : m.redo_impossible(),
      description: null,
      show: null,
    };
  }
  const where = placeLabel(step.place, nowMs);
  if (step.outcome === "elsewhere") {
    const again = command === "undo" ? m.undo_again() : m.redo_again();
    return {
      close: null,
      title:
        command === "undo"
          ? m.undo_elsewhere({ what: WHAT[step.action]() })
          : m.redo_elsewhere({ what: WHAT[step.action]() }),
      description: where === null ? again : `${where} · ${again}`,
      show: step.place,
    };
  }
  return {
    close: stepNoticeId(step.step),
    title: DONE[command][step.action](),
    description: where,
    show: null,
  };
}
