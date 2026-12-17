import { afterAll, beforeAll, describe, it } from "vitest";
import { transaction } from "./database";
import { seedEpisode, t0, tempDatabase, type TempDatabase } from "./test-helpers";
import { addVocabularyWord, vocabularyOf } from "./vocabulary";

// Opt-in: SONDINE_BENCH=1 pnpm --filter @sondine/db bench
// What every dictation's end reads: the vocabulary, on a synthetic history
// of 1 000 corrections, 300 Vocabulary words and 200 people. Prints time per
// call; no text.
const enabled = process.env["SONDINE_BENCH"] === "1";

function time(fn: () => unknown, runs = 40): { medianMs: number; p95Ms: number } {
  for (let warm = 0; warm < 3; warm++) fn();
  const samples: number[] = [];
  for (let index = 0; index < runs; index++) {
    const start = process.hrtime.bigint();
    fn();
    samples.push(Number(process.hrtime.bigint() - start) / 1e6);
  }
  samples.sort((a, b) => a - b);
  const pick = (q: number) =>
    Number((samples[Math.floor(q * (samples.length - 1))] ?? 0).toFixed(3));
  return { medianMs: pick(0.5), p95Ms: pick(0.95) };
}

describe.runIf(enabled)("vocabularyOf", () => {
  let temp: TempDatabase;
  beforeAll(() => {
    temp = tempDatabase();
    const { trackRunId } = seedEpisode(temp.db, [[0, 30]]);
    const client = temp.db.client;
    transaction(temp.db, () => {
      const edit = client.prepare(
        `INSERT INTO user_assertions (kind, track_run_id, sample_start, sample_end, payload, origin, created_at_ms)
         VALUES ('transcript_edit', ?, 0, 16000, ?, 'app', ?)`,
      );
      // Distinct names (digits would be dropped by tokenization): base-26 letters.
      const name = (index: number) => {
        let text = "";
        for (let rest = index + 26; rest > 0; rest = Math.floor(rest / 26)) {
          text = String.fromCodePoint(97 + (rest % 26)) + text;
        }
        return text;
      };
      for (let index = 0; index < 1_000; index++) {
        const payload = {
          text: `je crois que Camille${name(index)} arrive`,
          original: `je crois que Kamille${name(index)} arrive`,
        };
        edit.run(trackRunId, JSON.stringify(payload), t0 + index);
      }
      for (let index = 0; index < 300; index++)
        addVocabularyWord(temp.db, { word: `Mot${name(index)}`, nowMs: t0 });
      const person = client.prepare(
        "INSERT INTO people (name, is_self, created_at_ms, updated_at_ms) VALUES (?, 0, ?, ?)",
      );
      for (let index = 0; index < 200; index++) person.run(`Personne ${name(index)}`, t0, t0);
    });
  }, 120_000);
  afterAll(() => temp.cleanup());

  it("measures it, unchanged and after a change", () => {
    console.log(
      "vocabularyOf, unchanged",
      time(() => vocabularyOf(temp.db)),
    );
    // A renamed person each time: built again.
    let renames = 0;
    const rename = temp.db.client.prepare("UPDATE people SET name = ? WHERE id = 1");
    console.log(
      "vocabularyOf, after a change",
      time(() => {
        renames += 1;
        rename.run(`Renommée ${renames}`);
        return vocabularyOf(temp.db);
      }),
    );
  });
});
