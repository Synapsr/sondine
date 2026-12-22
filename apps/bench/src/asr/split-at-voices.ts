import type { VoiceTurn } from "@sondine/engines";

// ADR 062's cut at voice changes, kept for the bench's light tiers (`asr
// diarization`), which reproduce ADR 062's figures; the product's DiCoW takes
// the diarizer's turns as they are (ADR 067).

/** A stretch of the audio given to one voice. */
export interface VoicePiece {
  readonly start: number;
  readonly end: number;
  /** The voice's name in the turns; "?" where no voice was heard in the whole region. */
  readonly speaker: string;
}

const FRAME_S = 0.01;

/**
 * Cuts each speech region where the main voice changes: a frame keeps the
 * voice of the frame before while that voice still speaks (so an overlap goes
 * to whoever held the floor), else takes the voice that speaks most in the
 * second around it; frames with no voice stay with their neighbours, and
 * pieces under `minPieceS` join the piece before.
 */
export function splitAtVoices(
  regions: readonly { readonly start: number; readonly end: number }[],
  turns: readonly VoiceTurn[],
  durationS: number,
  minPieceS = 0.5,
): VoicePiece[] {
  const frames = Math.ceil(durationS / FRAME_S) + 1;
  const activity = new Map<string, Uint8Array>();
  for (const turn of turns) {
    let row = activity.get(turn.speaker);
    if (row === undefined) {
      row = new Uint8Array(frames);
      activity.set(turn.speaker, row);
    }
    row.fill(1, Math.max(0, Math.round(turn.start / FRAME_S)), Math.round(turn.end / FRAME_S));
  }
  const rows = [...activity.entries()];
  const near = (row: Uint8Array, f: number) => {
    let sum = 0;
    for (let g = Math.max(0, f - 50); g < Math.min(frames, f + 50); g += 1) sum += row[g] ?? 0;
    return sum;
  };
  const pieces: VoicePiece[] = [];
  for (const region of regions) {
    const from = Math.max(0, Math.round(region.start / FRAME_S));
    const to = Math.min(frames, Math.round(region.end / FRAME_S));
    const labels: (string | null)[] = [];
    let current: string | null = null;
    for (let f = from; f < to; f += 1) {
      const active = rows.filter(([, row]) => row[f] === 1);
      if (current !== null && active.some(([speaker]) => speaker === current)) {
        labels.push(current);
        continue;
      }
      if (active.length > 0) {
        current = active.toSorted((a, b) => near(b[1], f) - near(a[1], f))[0]?.[0] ?? null;
      }
      labels.push(current);
    }
    const first = labels.find((label) => label !== null) ?? "?";
    const runs: { start: number; end: number; speaker: string }[] = [];
    labels.forEach((label, i) => {
      const speaker = label ?? first;
      const last = runs.at(-1);
      if (last !== undefined && last.speaker === speaker) last.end = (from + i + 1) * FRAME_S;
      else runs.push({ start: (from + i) * FRAME_S, end: (from + i + 1) * FRAME_S, speaker });
    });
    const merged: typeof runs = [];
    for (const piece of runs) {
      const last = merged.at(-1);
      if (
        last !== undefined &&
        (piece.end - piece.start < minPieceS || last.speaker === piece.speaker)
      ) {
        last.end = piece.end;
      } else merged.push({ ...piece });
    }
    // A short first piece has none before it: it joins the next one, so no
    // sample of the region is lost (the bench's rule too).
    const [head, next] = merged;
    if (head !== undefined && next !== undefined && head.end - head.start < minPieceS) {
      next.start = head.start;
      merged.shift();
    }
    pieces.push(...merged);
  }
  return pieces;
}
