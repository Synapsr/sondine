import { EngineError, type Heard, type LiveDiarizer } from "@sondine/engines";
import type { ReadTrackAudio } from "../src/core/audio/track-audio";

// A live diarizer that hears who speaks in the samples themselves: a stretch
// of value 1000 × (n + 1) is person n, 0 is silence. Like the real one, it
// numbers voices in the order its stream meets them, settles all but the last
// second, and knows nobody in another stream.

const RATE = 16_000;

export interface FakeDiarizer extends LiveDiarizer {
  /** Seconds given to each stream, silence included. */
  readonly fed: Map<string, number>;
  readonly forgotten: string[];
  stops: number;
  /** The next piece fails with this. */
  fail: EngineError | null;
  /** The next piece waits for `release`. */
  hang: boolean;
  release: () => void;
}

interface Stream {
  samples: number;
  person: number;
  since: number;
  readonly voices: number[];
  pending: { start: number; end: number; voice: number }[];
}

export function fakeDiarizer(): FakeDiarizer {
  const streams = new Map<string, Stream>();
  let cancel = () => undefined as void;
  const hear = (stream: Stream, samples: Int16Array): Heard => {
    const voiceOf = (person: number) => {
      if (!stream.voices.includes(person)) stream.voices.push(person);
      return stream.voices.indexOf(person);
    };
    for (const sample of samples) {
      const person = Math.round(sample / 1000) - 1;
      if (person !== stream.person) {
        if (stream.person >= 0) {
          stream.pending.push({
            start: stream.since / RATE,
            end: stream.samples / RATE,
            voice: voiceOf(stream.person),
          });
        }
        stream.person = person;
        stream.since = stream.samples;
      }
      stream.samples += 1;
    }
    const settled = stream.samples / RATE - 1;
    const segments = stream.pending.filter((segment) => segment.end <= settled);
    stream.pending = stream.pending.filter((segment) => segment.end > settled);
    const speaking = stream.pending.map(({ start, voice }) => ({ start, voice }));
    if (stream.person >= 0) {
      speaking.push({ start: stream.since / RATE, voice: voiceOf(stream.person) });
    }
    return { settled, segments, speaking: speaking.filter(({ start }) => start < settled) };
  };
  const fake: FakeDiarizer = {
    fed: new Map(),
    forgotten: [],
    stops: 0,
    fail: null,
    hang: false,
    release: () => undefined,
    async push(id, samples) {
      fake.fed.set(id, (fake.fed.get(id) ?? 0) + samples.length / RATE);
      if (fake.fail !== null) {
        const error = fake.fail;
        fake.fail = null;
        throw error;
      }
      if (fake.hang) {
        fake.hang = false;
        await new Promise<void>((resolve, reject) => {
          fake.release = resolve;
          cancel = () => reject(new EngineError("cancelled", "stopped"));
        });
      }
      const stream = streams.get(id) ?? {
        samples: 0,
        person: -1,
        since: 0,
        voices: [],
        pending: [],
      };
      streams.set(id, stream);
      return hear(stream, samples);
    },
    forget(id) {
      fake.forgotten.push(id);
      streams.delete(id);
    },
    async stop() {
      fake.stops += 1;
      streams.clear();
      cancel();
    },
    pid: () => undefined,
  };
  return fake;
}

/** Who speaks when on a track run: [from, to, person], in seconds of the run. */
export type Talk = readonly (readonly [number, number, number])[];

export function talkReader(talks: ReadonlyMap<number, Talk>): ReadTrackAudio {
  return ({ trackRunId, sampleStart, sampleEnd }) => {
    const samples = new Int16Array(sampleEnd - sampleStart);
    for (const [from, to, person] of talks.get(trackRunId) ?? []) {
      const start = Math.max(0, Math.round(from * RATE) - sampleStart);
      const end = Math.min(samples.length, Math.round(to * RATE) - sampleStart);
      if (end > start) samples.fill(1000 * (person + 1), start, end);
    }
    return { samples, missing: [] };
  };
}
