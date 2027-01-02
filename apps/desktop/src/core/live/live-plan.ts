import type { AnalysisInput } from "@sondine/db";
import type { LiveUnit } from "../analysis/requests";
import type { Span, VoicedExtent, VoicedTurn, VoiceState } from "./live-voices";

// What the live engine reads once voices are told apart (ADR 068): on the
// side the diarizer hears, a unit per turn in place of one per sentence; on
// the other side, and wherever no voice is known, the sentences as they were.

/**
 * Whose voices are told apart: in a call, those of the sound the Mac plays
 * (the microphone is the user's); in a room, the microphone's. A video or
 * music is never heard by the diarizer, nor is a kind not known yet.
 */
export type VoiceSide = "played" | "heard";

export function voiceSide(context: AnalysisInput["context"]): VoiceSide | null {
  if (context === "call") return "played";
  return context === "in_person" || context === "mixed" ? "heard" : null;
}

export const onSide = (trackKey: string, side: VoiceSide): boolean =>
  trackKey.startsWith("input:") === (side === "heard");

/** A unit whose voice is known: one turn. */
export interface VoicedUnit extends LiveUnit {
  readonly voice?: number;
}

/**
 * What the diarizer may hear of a conversation: the sentences of its side,
 * and the ones still being said (`tails`), as far as they are imported.
 */
export function voicedExtents(
  input: AnalysisInput,
  side: VoiceSide,
  units: readonly LiveUnit[],
  tails: readonly LiveUnit[],
  isReady: (unit: LiveUnit) => boolean,
  watermarks: ReadonlyMap<number, number>,
): VoicedExtent[] {
  const starts = new Map(
    input.regions.map((region) => [region.trackRunId, region.runStartedWallMs]),
  );
  const extent = (unit: LiveUnit, done: boolean): VoicedExtent[] => {
    const to = done
      ? unit.sampleEnd
      : Math.min(unit.sampleEnd, watermarks.get(unit.trackRunId) ?? 0);
    if (!onSide(unit.trackKey, side) || to <= unit.sampleStart) return [];
    return [
      {
        trackRunId: unit.trackRunId,
        from: unit.sampleStart,
        to,
        done,
        startMs: (starts.get(unit.trackRunId) ?? 0) + (unit.sampleStart * 1000) / unit.sampleRate,
      },
    ];
  };
  return [
    ...units.flatMap((unit) => extent(unit, isReady(unit))),
    ...tails.flatMap((tail) => extent(tail, false)),
  ].toSorted((a, b) => a.startMs - b.startMs);
}

/**
 * The sentences still being said without what the ones before them hold: a
 * region's pre-roll reaches into the end of the last one.
 */
export function afterSentences(
  tails: readonly LiveUnit[],
  sentences: readonly LiveUnit[],
): LiveUnit[] {
  return tails.flatMap((tail) => {
    const from = sentences
      .filter((unit) => unit.trackRunId === tail.trackRunId && unit.sampleStart <= tail.sampleStart)
      .reduce((end, unit) => Math.max(end, unit.sampleEnd), tail.sampleStart);
    if (from === tail.sampleStart) return [tail];
    return from < tail.sampleEnd ? [part(tail, from, tail.sampleEnd)] : [];
  });
}

/** The unbroken speech a unit is in: `units` that touch taken together. */
export function stretches(units: readonly LiveUnit[]): (unit: LiveUnit) => Span {
  const runs = new Map<number, { from: number; to: number }[]>();
  for (const { trackRunId, sampleStart, sampleEnd } of units.toSorted(
    (a, b) => a.sampleStart - b.sampleStart,
  )) {
    const spans = runs.get(trackRunId) ?? [];
    runs.set(trackRunId, spans);
    const last = spans.at(-1);
    if (last !== undefined && sampleStart <= last.to) last.to = Math.max(last.to, sampleEnd);
    else spans.push({ from: sampleStart, to: sampleEnd });
  }
  return (unit) =>
    runs
      .get(unit.trackRunId)
      ?.find((span) => span.from <= unit.sampleStart && span.to >= unit.sampleEnd) ?? {
      from: unit.sampleStart,
      to: unit.sampleEnd,
    };
}

/** A stretch this short between two things already read is not read on its own. */
const MIN_REST = 8_000;
/**
 * Speech the diarizer heard and gave to nobody is read from 2 s on: a voice
 * past the eighth. Shorter, the engine makes up more words than it finds
 * (bench/results/live-voices-app-2027-01-01.md).
 */
const MIN_NOBODY = 32_000;

/** Where the app heard speech in a run, without the roll around it. */
export const speechOf = (input: AnalysisInput, trackRunId: number): Span[] =>
  input.regions
    .filter((region) => region.trackRunId === trackRunId)
    .map(({ sliceStart, sliceEnd, sampleEnd }) => ({
      from: sliceStart,
      to: sliceEnd ?? sampleEnd ?? sliceStart,
    }));

/**
 * The units of one sentence by what is known of its voices: its turns, and
 * the long speech (`speech`) none of them holds; all of it when nobody was
 * told apart in it; what no turn holds when its voices did not come in time.
 * A turn that goes on in the next sentence, without a break (`stretch`), is
 * read whole, by the one it begins in.
 */
export function voicedUnits(
  unit: LiveUnit,
  state: VoiceState,
  turns: readonly VoicedTurn[],
  stretch: Span,
  speech: readonly Span[],
): VoicedUnit[] {
  const inside = turns.flatMap((turn): (Span & { readonly voice: number })[] => {
    if (turn.trackRunId !== unit.trackRunId) return [];
    const from = Math.max(turn.from, stretch.from);
    const to = Math.min(turn.to, stretch.to);
    return from < unit.sampleEnd && to > unit.sampleStart ? [{ from, to, voice: turn.voice }] : [];
  });
  const voiced = inside
    .filter(({ from }) => from >= unit.sampleStart)
    .map(({ from, to, voice }) => ({
      ...part(unit, from, to),
      key: `${keyOf(unit, from, to)}:v${voice}`,
      voice,
    }));
  if (state === "pending") return voiced;
  if (inside.length === 0) return [unit];
  const whole = { from: unit.sampleStart, to: unit.sampleEnd };
  const rest =
    state === "none"
      ? between(whole, inside, MIN_REST)
      : speech.flatMap((span) =>
          between(
            { from: Math.max(span.from, whole.from), to: Math.min(span.to, whole.to) },
            inside,
            MIN_NOBODY,
          ),
        );
  return [...voiced, ...rest.map(({ from, to }) => part(unit, from, to))];
}

/** What of a span no turn holds, in parts of at least `least`. */
function between(span: Span, turns: readonly Span[], least: number): Span[] {
  const parts: Span[] = [];
  let { from } = span;
  for (const turn of [...turns.toSorted((a, b) => a.from - b.from), null]) {
    const to = Math.min(span.to, turn?.from ?? span.to);
    if (to - from >= least) parts.push({ from, to });
    from = Math.max(from, turn?.to ?? from);
  }
  return parts;
}

const keyOf = (unit: LiveUnit, from: number, to: number) => `${unit.trackRunId}:${from}:${to}`;

const part = (unit: LiveUnit, from: number, to: number): LiveUnit => ({
  ...unit,
  sampleStart: from,
  sampleEnd: to,
  key: keyOf(unit, from, to),
});
