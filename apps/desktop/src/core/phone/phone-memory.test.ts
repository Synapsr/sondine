import type { JournalCitation, JournalCommitment } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { commitmentLine } from "./phone-memory";

// Invented words only.

const sentence = (segmentId: number, text: string): JournalCitation => ({
  episodeId: 4,
  segmentId,
  startMs: segmentId * 1_000,
  endMs: segmentId * 1_000 + 900,
  speaker: null,
  text,
});

const commitment = (fields: Partial<JournalCommitment> = {}): JournalCommitment => ({
  itemId: 1,
  markId: null,
  episodeId: 4,
  text: "envoyer ça",
  voices: [],
  edited: false,
  status: "open",
  stale: false,
  startMs: 3_000,
  citations: [sentence(3, "Je t'envoie ça demain.")],
  who: null,
  to: null,
  due: "2026-12-04",
  dueText: "demain",
  brief: null,
  doneHint: null,
  ...fields,
});

describe("a commitment on the iPhone", () => {
  it("shows its brief's words with every sentence they rest on", () => {
    const line = commitmentLine(
      commitment({
        brief: {
          status: "written",
          title: "Envoyer le devis signé de la cuisine",
          context: null,
          citations: [
            sentence(1, "Tu as reçu le devis de la cuisine ?"),
            sentence(3, "Je t'envoie ça."),
          ],
        },
      }),
    );
    expect(line.text).toBe("Envoyer le devis signé de la cuisine");
    expect(line.sentenceIds).toEqual([1, 3]);
    expect(line.startMs).toBe(1_000);
  });

  it("keeps the journal's words and sentence without a brief", () => {
    const line = commitmentLine(commitment());
    expect(line.text).toBe("envoyer ça");
    expect(line.sentenceIds).toEqual([3]);
  });
});
