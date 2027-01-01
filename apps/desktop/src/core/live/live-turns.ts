import type { Heard } from "@sondine/engines";

// From what the diarizer settles to turns one can read (ADR 068): a voice's
// segments under 0.5 s apart are one turn while it stays under 10 s, turns
// under 0.2 s are dropped, and a voice that never pauses is cut after 15 s at
// the quietest point of its last two. The rules the 26.3 % were measured with
// (bench/results/live-voices-2026-12-31.md). Times are seconds of the stream.

export const TURN_JOIN_S = 0.5;
export const TURN_LONGEST_S = 10;
export const TURN_SHORTEST_S = 0.2;
export const TURN_CUT_S = 15;
const CUT_WINDOW_S = 2;

export interface StreamTurn {
  /** The diarizer's number, from 0, good for its stream only. */
  readonly voice: number;
  readonly start: number;
  readonly end: number;
}

export class LiveTurns {
  private readonly turns = new Map<number, { start: number; end: number }>();
  /** The end of each open turn's last final segment; absent while only being said. */
  private readonly ends = new Map<number, number>();
  /** Where a voice that never pauses was cut: its segment's start, when it comes. */
  private readonly cuts = new Map<number, number>();
  private finished: StreamTurn[] = [];
  private readonly quietest: (from: number, to: number) => number;

  /** `quietest`: the quietest moment of the stream between two times. */
  constructor(quietest: (from: number, to: number) => number) {
    this.quietest = quietest;
  }

  /** Takes what one piece settled; the turns it finished, in the order they did. */
  hear({ settled, segments, speaking }: Heard): StreamTurn[] {
    for (const segment of segments) this.segment(segment.voice, segment.start, segment.end);
    const since = new Map(speaking.map(({ voice, start }) => [voice, start]));
    for (const voice of new Set([...this.turns.keys(), ...since.keys()])) {
      this.goOn(voice, since.get(voice), settled);
    }
    const done = this.finished;
    this.finished = [];
    return done;
  }

  /** The turns still growing. */
  open(): StreamTurn[] {
    return [...this.turns].map(([voice, turn]) => ({ voice, ...turn }));
  }

  private segment(voice: number, from: number, end: number): void {
    let start = from;
    const cut = this.cuts.get(voice);
    if (cut !== undefined) {
      this.cuts.delete(voice);
      start = Math.max(start, cut);
      if (end <= start) {
        this.turns.delete(voice);
        return;
      }
    }
    const turn = this.turns.get(voice);
    const last = this.ends.get(voice);
    const joins =
      turn !== undefined &&
      (last === undefined || (start - last < TURN_JOIN_S && end - turn.start < TURN_LONGEST_S));
    if (joins) turn.end = end;
    else {
      this.close(voice, last);
      this.turns.set(voice, { start, end });
    }
    this.ends.set(voice, end);
  }

  /** What `settled` says of a voice: its turn may still grow, ends, or begins. */
  private goOn(voice: number, speakingSince: number | undefined, settled: number): void {
    let turn = this.turns.get(voice);
    const last = this.ends.get(voice);
    if (turn !== undefined && last !== undefined) {
      const mayJoin =
        speakingSince === undefined
          ? settled - last < TURN_JOIN_S
          : speakingSince - last < TURN_JOIN_S && settled - turn.start < TURN_LONGEST_S;
      if (!mayJoin) {
        this.close(voice, last);
        turn = undefined;
      }
    }
    if (speakingSince === undefined) return;
    if (turn === undefined) {
      turn = { start: speakingSince, end: speakingSince };
      this.turns.set(voice, turn);
    }
    turn.end = Math.max(turn.end, settled);
    if (settled - turn.start < TURN_CUT_S) return;
    // No pause for that long: the turn ends here all the same, and goes on in the next one.
    const cut = this.quietest(settled - CUT_WINDOW_S, settled);
    this.close(voice, cut);
    this.cuts.set(voice, cut);
    this.turns.set(voice, { start: cut, end: settled });
  }

  private close(voice: number, end: number | undefined): void {
    const turn = this.turns.get(voice);
    this.turns.delete(voice);
    this.ends.delete(voice);
    if (turn === undefined) return;
    const done = { voice, start: turn.start, end: end ?? turn.end };
    if (done.end - done.start >= TURN_SHORTEST_S) this.finished.push(done);
  }
}

/** The middle of the quietest 0.1 s of `samples` (16 kHz), in seconds from their start. */
export function quietestMoment(samples: Int16Array): number {
  const step = 1_600;
  let best = samples.length;
  let least = Number.POSITIVE_INFINITY;
  for (let at = 0; at + step <= samples.length; at += step / 2) {
    let energy = 0;
    for (let i = at; i < at + step; i += 1) {
      const sample = samples[i] ?? 0;
      energy += sample * sample;
    }
    if (energy < least) {
      least = energy;
      best = at + step / 2;
    }
  }
  return best / 16_000;
}
