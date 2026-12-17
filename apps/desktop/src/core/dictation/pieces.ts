// Text while speaking (ADR 056): a dictation is cut into pieces at its
// pauses, found on the samples themselves. A piece that ended is transcribed
// once and its text kept; the piece being said is transcribed again now and
// then for the indicator. At the release only the last piece is left.

export const SAMPLE_RATE = 16_000;
/** 20 ms frames. */
const FRAME = 320;
/** A pause: this long under the speech's level. */
export const PAUSE_MS = 300;
/** A piece is at least this long, so a breath does not cut a word in two. */
export const PIECE_MIN_MS = 1_000;
/** A piece is at most this long: past it, it is cut at its quietest moment. */
export const PIECE_MAX_MS = 8_000;
/** Below the loudest frames by this much, a frame is quiet. */
const BELOW_SPEECH_DB = 20;
/** Above the quietest frames by at least this much, a frame may be speech. */
const ABOVE_FLOOR_DB = 6;

/** Each 20 ms frame's level in dBFS. */
export function frameLevels(samples: Int16Array, from: number, to: number): Float64Array {
  const count = Math.max(0, Math.floor((to - from) / FRAME));
  const levels = new Float64Array(count);
  for (let frame = 0; frame < count; frame += 1) {
    let sum = 0;
    const start = from + frame * FRAME;
    for (let i = start; i < start + FRAME; i += 1) {
      const value = (samples[i] ?? 0) / 32_768;
      sum += value * value;
    }
    levels[frame] = 10 * Math.log10(sum / FRAME + 1e-12);
  }
  return levels;
}

function percentile(values: Float64Array, share: number): number {
  if (values.length === 0) return -120;
  const sorted = Float64Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? -120;
}

/**
 * Where the piece starting at `from` ends: the middle of the last pause of
 * at least `PAUSE_MS` before `to` that leaves a piece of `PIECE_MIN_MS`, or
 * the quietest frame once the piece passed `PIECE_MAX_MS`; null when it goes
 * on. `to` is how far the audio is known (a pause still going on at `to`
 * counts only once it lasted).
 */
export function pieceEnd(samples: Int16Array, from: number, to: number): number | null {
  const levels = frameLevels(samples, from, to);
  if (levels.length === 0) return null;
  const loud = percentile(levels, 0.9);
  const floor = percentile(levels, 0.1);
  const quiet = Math.max(loud - BELOW_SPEECH_DB, floor + ABOVE_FLOOR_DB);
  const minFrames = Math.ceil((PIECE_MIN_MS * SAMPLE_RATE) / 1000 / FRAME);
  const pauseFrames = Math.ceil((PAUSE_MS * SAMPLE_RATE) / 1000 / FRAME);
  // Nothing stands out of the noise: no speech yet, no cut.
  if (loud - floor < ABOVE_FLOOR_DB) return null;
  let cut: number | null = null;
  let run = 0;
  for (let frame = 0; frame < levels.length; frame += 1) {
    if ((levels[frame] ?? 0) <= quiet) {
      run += 1;
      continue;
    }
    if (run >= pauseFrames) {
      const middle = frame - Math.floor(run / 2);
      if (middle >= minFrames) cut = middle;
    }
    run = 0;
  }
  // A pause still going on at `to`: the speech before it ended.
  if (run >= pauseFrames) {
    const middle = levels.length - Math.floor(run / 2);
    if (middle >= minFrames && levels.length - run > 0) cut = middle;
  }
  if (cut !== null) return from + cut * FRAME;
  const maxFrames = Math.floor((PIECE_MAX_MS * SAMPLE_RATE) / 1000 / FRAME);
  if (levels.length < maxFrames) return null;
  // Too long without a pause: its quietest frame in its last quarter.
  let quietest = Math.floor(maxFrames * 0.75);
  for (let frame = quietest; frame < maxFrames; frame += 1) {
    if ((levels[frame] ?? 0) < (levels[quietest] ?? 0)) quietest = frame;
  }
  return from + quietest * FRAME;
}

/** Texts of consecutive pieces, as one. */
export function joinPieces(texts: readonly string[]): string {
  return texts
    .map((text) => text.trim())
    .filter((text) => text !== "")
    .join(" ");
}

/** The 20 ms frames of [from, to) above the speech's quiet level, judged on the whole dictation. */
function framesAbove(samples: Int16Array, from: number, to: number): number {
  const all = frameLevels(samples, 0, to);
  const part = frameLevels(samples, from, to);
  if (part.length === 0) return 0;
  const loud = percentile(all, 0.9);
  const floor = percentile(all, 0.1);
  const quiet = Math.max(loud - BELOW_SPEECH_DB, floor + ABOVE_FLOOR_DB);
  let above = 0;
  for (const level of part) if (level > quiet) above += 1;
  return above;
}

/**
 * Whether [from, to) holds speech, against the loudest frames of the whole
 * dictation: the end of a dictation is most often silence before the key
 * comes up, and transcribing silence adds words.
 */
export function hasSpeech(samples: Int16Array, from: number, to: number): boolean {
  // A syllable or more.
  return framesAbove(samples, from, to) * FRAME >= (150 * SAMPLE_RATE) / 1000;
}

/**
 * Whether [from, to) holds any sound above the speech's quiet level, even
 * shorter than a syllable: the end of a word said after the release.
 */
export function hasSound(samples: Int16Array, from: number, to: number): boolean {
  if (framesAbove(samples, from, to) > 0) return true;
  // Its last, incomplete frame: the 20 ms that end at `to` (some before `from`, which only
  // ever makes it say sound).
  return (to - from) % FRAME !== 0 && framesAbove(samples, Math.max(0, to - FRAME), to) > 0;
}
