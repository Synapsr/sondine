// vocabulary.mts IN.jsonl OUT.jsonl : `vocabulary/4` as the app applies it at publish (packages/core), on segments that
// sondine-readable already gave capitals. Each line: {id, segments:[{text,...}], names:[...]}; the list as Vocabulary words, no heard forms.
import { readFileSync, writeFileSync } from "node:fs";
import { applyVocabulary, buildVocabulary, namesWrittenIn } from "@sondine/core";
const [input = "", output = ""] = process.argv.slice(2);
if (!input) throw new Error("usage: IN.jsonl [OUT.jsonl]");
const out: string[] = [];
for (const line of readFileSync(input, "utf8").split("\n").filter(Boolean)) {
  const r = JSON.parse(line) as { id: string; segments: { text: string }[]; names: string[] };
  const vocabulary = buildVocabulary({ corrections: [], names: r.names });
  const written = namesWrittenIn(r.segments.map((s) => s.text));
  let replaced = 0;
  const segments = r.segments.map((s) => {
    const a = applyVocabulary({ text: s.text }, vocabulary, written);
    replaced += a.replaced;
    return { ...s, text: a.segment.text };
  });
  out.push(JSON.stringify({ id: r.id, segments, replaced }));
}
writeFileSync(output, out.join("\n") + "\n");
