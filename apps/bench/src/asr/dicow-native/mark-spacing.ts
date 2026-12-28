// The spaces `spaceAfterMarks` adds to DiCoW's words (ADR 067, « A space
// after a mark »), on outputs of the DiCoW worker already on disk: one `end`
// per line (`.jsonl`) or per file (`.json`). Prints the count per corpus and
// checks that only spaces were added: the old text is the new one less
// exactly those spaces, every other word keeps its text and times to the
// byte, a cut word's pieces start and end where it did. Writes the cut words
// to OUT.tsv, for reading by hand; never in the repository.
//
//   node apps/bench/src/asr/dicow-native/mark-spacing.ts OUT.tsv name=path[,path...] ...
import { readFileSync, writeFileSync } from "node:fs";
import type {
  AsrResult,
  AsrSegment,
  AsrToken,
} from "../../../../../packages/engines/src/contract.ts";
import { spaceAfterMarks } from "../../../../../packages/engines/src/mark-spacing.ts";

interface WorkerEnd {
  readonly id?: string;
  readonly text: string;
  readonly segments: readonly { start: number; end: number; text: string; speaker: number }[];
  readonly tokens: readonly { start: number; end: number; text: string }[];
}

const ends = (path: string): WorkerEnd[] =>
  readFileSync(path, "utf8")
    .split("\n")
    .flatMap((line) => {
      if (line.trim() === "") return [];
      try {
        const end = JSON.parse(line) as Partial<WorkerEnd>;
        return Array.isArray(end.segments) &&
          Array.isArray(end.tokens) &&
          typeof end.text === "string"
          ? [end as WorkerEnd]
          : [];
      } catch {
        return [];
      }
    });

/** The worker's flat words back in their segments, by count, as the engine reads them. */
function asResult(end: WorkerEnd): AsrResult {
  const words = [...end.tokens];
  const segments: AsrSegment[] = end.segments.map((segment) => {
    const n = segment.text.trim() === "" ? 0 : segment.text.trim().split(/\s+/u).length;
    return {
      startSec: segment.start,
      endSec: segment.end,
      text: segment.text,
      speaker: segment.speaker,
      tokens: words
        .splice(0, n)
        .map((word) => ({ startSec: word.start, endSec: word.end, text: word.text })),
    };
  });
  return {
    requestId: end.id ?? "r",
    text: end.text,
    stop: "complete",
    segments,
    languages: [],
    provenance: {
      engineId: "bench",
      engineVersion: "1",
      runtime: "bench",
      adapterClass: "product",
      modelSha256: "",
      config: {},
    },
    metrics: { audioMs: 0, computeMs: 0 },
  };
}

/** Whether `before` is `after` less exactly `n` spaces. */
function onlySpaces(before: string, after: string, n: number): boolean {
  let i = 0;
  let removed = 0;
  for (const character of after) {
    if (before[i] === character) i++;
    else if (character === " ") removed++;
    else return false;
  }
  return i === before.length && removed === n;
}

const same = (a: AsrToken, b: AsrToken | undefined) =>
  b !== undefined && a.text === b.text && a.startSec === b.startSec && a.endSec === b.endSec;

const [out, ...corpora] = process.argv.slice(2);
if (out === undefined || corpora.length === 0) {
  console.error("usage: mark-spacing.ts OUT.tsv name=path[,path...] ...");
  process.exit(2);
}
const cuts: string[] = [];
for (const corpus of corpora) {
  const [name = "", paths = ""] = corpus.split("=");
  let requests = 0;
  let lines = 0;
  let changed = 0;
  let added = 0;
  for (const end of paths.split(",").flatMap(ends)) {
    requests++;
    const before = asResult(end);
    const spaced = spaceAfterMarks(before);
    lines += before.segments.length;
    added += spaced.added;
    if (spaced.added === 0) {
      if (spaced.result !== before) throw new Error(`${name}: a new result without a space`);
      continue;
    }
    if (!onlySpaces(before.text, spaced.result.text, spaced.added))
      throw new Error(`${name}: not only spaces`);
    before.segments.forEach((segment, s) => {
      const after = spaced.result.segments[s];
      if (
        after === undefined ||
        after.startSec !== segment.startSec ||
        after.endSec !== segment.endSec
      ) {
        throw new Error(`${name}: a segment moved`);
      }
      if (after.text !== segment.text) changed++;
      let j = 0;
      for (const token of segment.tokens) {
        if (same(token, after.tokens[j])) {
          j++;
          continue;
        }
        const word = token.text.trim();
        const pieces: AsrToken[] = [];
        while (
          j < after.tokens.length &&
          pieces.map((p) => p.text.trim()).join("").length < word.length
        ) {
          const piece = after.tokens[j++];
          if (piece !== undefined) pieces.push(piece);
        }
        const first = pieces[0];
        const last = pieces.at(-1);
        if (
          pieces.map((p) => p.text.trim()).join("") !== word ||
          first?.startSec !== token.startSec ||
          last?.endSec !== token.endSec ||
          pieces.some((p, k) => k > 0 && p.startSec !== pieces[k - 1]?.endSec)
        ) {
          throw new Error(`${name}: a cut word's times`);
        }
        cuts.push(
          [
            name,
            before.requestId,
            word,
            pieces.map((p) => p.text.trim()).join(" | "),
            pieces.map((p) => `${p.startSec}-${p.endSec}`).join(" "),
          ].join("\t"),
        );
      }
      if (j !== after.tokens.length) throw new Error(`${name}: a word too many`);
    });
  }
  console.log(`${name}: ${requests} requests, ${lines} lines, ${added} spaces in ${changed} lines`);
}
writeFileSync(out, `${cuts.join("\n")}\n`);
console.log(`${cuts.length} words cut, in ${out}`);
