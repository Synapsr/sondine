// A stand-in for `sondine-live worker MODEL` (ADR 068), run by Node directly:
//
//   node fake-live-worker.ts --scenario NAME [--log FILE] worker MODEL --device gpu
//
// It settles all but the last second of a stream. Samples say who speaks: a
// stretch of value 1000 × (n + 1) is voice n, 0 is silence. `hang` never
// answers a piece, `crash` exits on the second, `wrong-version` is another
// release, `silent` never gets ready.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  allowPositionals: true,
  strict: false,
  options: { scenario: { type: "string", default: "normal" }, log: { type: "string" } },
});
const log = (entry: object) => {
  if (typeof values.log === "string") appendFileSync(values.log, `${JSON.stringify(entry)}\n`);
};
const send = (message: object) => process.stdout.write(`${JSON.stringify(message)}\n`);
log({ event: "start", pid: process.pid, argv: process.argv.slice(process.argv.indexOf("worker")) });

interface Stream {
  samples: number;
  /** The stretch under way. */
  voice: number;
  since: number;
  pending: [number, number, number][];
}
const streams = new Map<string, Stream>();
let pieces = 0;
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  const message = JSON.parse(line) as { type: string; id: string; seq: number; pcm: string };
  if (message.type === "cancel") {
    log({ event: "cancel", id: message.id });
    streams.delete(message.id);
    return;
  }
  pieces += 1;
  if (values.scenario === "hang") return;
  if (values.scenario === "crash" && pieces === 2) process.exit(7);
  const stream = streams.get(message.id) ?? { samples: 0, voice: -1, since: 0, pending: [] };
  streams.set(message.id, stream);
  const bytes = Buffer.from(message.pcm, "base64");
  for (let i = 0; i < bytes.length; i += 2) {
    const voice = Math.round(bytes.readInt16LE(i) / 1000) - 1;
    if (voice !== stream.voice) {
      if (stream.voice >= 0) stream.pending.push([stream.since, stream.samples, stream.voice]);
      stream.voice = voice;
      stream.since = stream.samples;
    }
    stream.samples += 1;
  }
  const settled = stream.samples - 16_000;
  const given = stream.pending.filter(([, end]) => end <= settled);
  stream.pending = stream.pending.filter(([, end]) => end > settled);
  const open =
    stream.voice >= 0
      ? [...stream.pending, [stream.since, stream.samples, stream.voice]]
      : stream.pending;
  log({ event: "piece", id: message.id, seq: message.seq, samples: bytes.length / 2 });
  send({
    type: "heard",
    id: message.id,
    seq: message.seq,
    settled: settled / 16_000,
    segments: given.map(([a, b, voice]) => [a / 16_000, b / 16_000, voice]),
    speaking: open
      .filter(([a]) => (a ?? 0) < settled)
      .map(([a, , voice]) => [(a ?? 0) / 16_000, voice]),
  });
});
lines.on("close", () => process.exit(0));
if (values.scenario !== "silent") {
  const version = values.scenario === "wrong-version" ? "0.0.1" : "0.9.3";
  send({ type: "ready", protocol: 3, version });
}
