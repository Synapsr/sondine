// Answers as `sondine-readable` does (native/Sources/sondine-readable), for
// readable.ts's tests: one JSON request on stdin, one answer on stdout. The
// scenario, before `--size`, says how: `write` capitalizes each segment's
// first word and ends its last with a period; the others break one rule each.
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  strict: false,
  options: {
    scenario: { type: "string", default: "write" },
    log: { type: "string" },
    marker: { type: "string" },
  },
});
const scenario = String(values.scenario);
const log = typeof values.log === "string" ? values.log : undefined;

interface Segment {
  speaker: number;
  start: number;
  end: number;
  words: string[];
}

const chunks: Buffer[] = [];
process.stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
process.stdin.on("end", () => {
  const request = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
    language: string;
    segments: Segment[];
  };
  if (log !== undefined) {
    appendFileSync(log, `${JSON.stringify({ argv: process.argv.slice(2), request })}\n`);
  }
  const written = request.segments.map((segment) => ({
    ...segment,
    words: segment.words.map((word, i) => {
      let text = i === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word;
      if (i === segment.words.length - 1) text += ".";
      return text;
    }),
  }));
  const answer = (checked: boolean, segments: Segment[]) =>
    process.stdout.write(`${JSON.stringify({ checked, segments })}\n`);
  switch (scenario) {
    case "unchecked":
      answer(false, request.segments);
      return;
    case "change":
      answer(
        true,
        written.map((segment) => ({ ...segment, words: segment.words.map(() => "autre") })),
      );
      return;
    case "garbage":
      process.stdout.write("not json\n");
      return;
    case "exit":
      process.exit(1);
      return;
    case "crash-once": {
      const marker = String(values.marker);
      if (!existsSync(marker)) {
        writeFileSync(marker, "");
        process.exit(3);
      }
      answer(true, written);
      return;
    }
    case "hang":
      setInterval(() => undefined, 1_000);
      return;
    default:
      answer(true, written);
  }
});
