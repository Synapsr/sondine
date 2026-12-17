import { SAMPLE_RATE } from "./pieces";

// Test audio only: never a recording, nothing committed (AGENTS.md).

/** Synthetic speech: a tone with a 4 Hz envelope (syllables); silence: faint noise. */
export function synthetic(parts: readonly ["speech" | "silence", number][]): Int16Array {
  const total = parts.reduce((sum, [, ms]) => sum + (ms * SAMPLE_RATE) / 1000, 0);
  const out = new Int16Array(total);
  let at = 0;
  let seed = 7;
  for (const [kind, ms] of parts) {
    const count = (ms * SAMPLE_RATE) / 1000;
    for (let i = 0; i < count; i += 1) {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      const noise = (seed / 2 ** 31 - 0.5) * 60;
      const t = (at + i) / SAMPLE_RATE;
      const voice =
        kind === "speech"
          ? 9_000 * Math.sin(2 * Math.PI * 180 * t) * (0.6 + 0.4 * Math.sin(8 * Math.PI * t))
          : 0;
      out[at + i] = Math.round(voice + noise);
    }
    at += count;
  }
  return out;
}
