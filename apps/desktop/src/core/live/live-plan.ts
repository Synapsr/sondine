import type { AnalysisInput } from "@sondine/db";
import type { LiveUnit } from "../analysis/requests";
import type { VoicedExtent, VoicedTurn, VoiceState } from "./live-voices";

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
        startMs:
          (starts.get(unit.trackRunId) ?? 0) + (unit.sampleStart * 1000) / unit.sampleRate,
      },
    ];
  };
  return [
    ...units.flatMap((unit) => extent(unit, isReady(unit))),
    ...tails.flatMap((tail) => extent(tail, false)),
  ].toSorted((a, b) => a.startMs - b.startMs);
}

/** A stretch this short between two things already read is not read on its own. */
const MIN_REST = 8_000;

/**
 * The units of one sentence by what is known of its voices: its turns; all of
 * it when nobody was told apart in it; what no turn holds when its voices did
 * not come in time.
 */
export function voicedUnits(
  unit: LiveUnit,
  state: VoiceState,
  turns: readonly VoicedTurn[],
): VoicedUnit[] {
  const inside = turns.flatMap((turn): VoicedUnit[] => {
    if (turn.trackRunId !== unit.trackRunId) return [];
    const from = Math.max(turn.from, unit.sampleStart);
    const to = Math.min(turn.to, unit.sampleEnd);
    if (to <= from) return [];
    return [{ ...part(unit, from, to), key: `${keyOf(unit, from, to)}:v${turn.voice}`, voice: turn.voice }];
  });
  if (state === "pending") return inside;
  if (inside.length === 0) return [unit];
  if (state === "heard") return inside;
  const rest: VoicedUnit[] = [];
  let from = unit.sampleStart;
  for (const turn of [...inside.toSorted((a, b) => a.sampleStart - b.sampleStart), null]) {
    const to = turn?.sampleStart ?? unit.sampleEnd;
    if (to - from >= MIN_REST) rest.push(part(unit, from, to));
    from = Math.max(from, turn?.sampleEnd ?? from);
  }
  return [...inside, ...rest];
}

const keyOf = (unit: LiveUnit, from: number, to: number) => `${unit.trackRunId}:${from}:${to}`;

const part = (unit: LiveUnit, from: number, to: number): LiveUnit => ({
  ...unit,
  sampleStart: from,
  sampleEnd: to,
  key: keyOf(unit, from, to),
});
