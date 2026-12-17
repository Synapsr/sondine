import { describe, expect, it } from "vitest";
import { commitmentShown } from "./commitment-shown";
import type { JournalCitation, JournalCommitment } from "./schemas";

const sentence = (segmentId: number, text: string): JournalCitation => ({
  episodeId: 1,
  segmentId,
  startMs: segmentId * 1_000,
  endMs: segmentId * 1_000 + 900,
  speaker: null,
  text,
});

const commitment = (fields: Partial<JournalCommitment> = {}): JournalCommitment => ({
  itemId: 1,
  markId: null,
  episodeId: 1,
  text: "envoyer ça",
  voices: [],
  edited: false,
  status: "open",
  stale: false,
  startMs: 3_000,
  citations: [sentence(3, "Je t'envoie ça demain.")],
  who: null,
  to: null,
  due: null,
  dueText: null,
  brief: null,
  doneHint: null,
  ...fields,
});

describe("what a commitment shows", () => {
  const brief = {
    status: "written" as const,
    title: "Envoyer le devis signé de la cuisine",
    context: null,
    citations: [sentence(1, "Tu as reçu le devis de la cuisine ?"), sentence(3, "Je t'envoie ça.")],
  };

  it("pairs a brief's words with the sentences it rests on", () => {
    expect(commitmentShown(commitment({ brief }))).toEqual({
      text: brief.title,
      citations: brief.citations,
      brief: true,
    });
  });

  it("shows every moment of a commitment said twice, the first first, beside its brief's lines", () => {
    const twice = commitment({
      brief: { ...brief, citations: [sentence(30, "Je t'envoie le devis.")] },
      citations: [sentence(3, "Je t'envoie ça demain."), sentence(30, "Je t'envoie le devis.")],
    });
    expect(commitmentShown(twice).citations.map((c) => c.segmentId)).toEqual([3, 30]);
  });

  it("keeps the journal's sentence with the journal's words, and the user's words", () => {
    expect(commitmentShown(commitment()).citations.map((c) => c.segmentId)).toEqual([3]);
    expect(commitmentShown(commitment({ brief, edited: true, text: "Mien" }))).toMatchObject({
      text: "Mien",
      brief: false,
    });
    expect(
      commitmentShown(commitment({ brief: { ...brief, status: "unsaid", title: null } })).text,
    ).toBe("envoyer ça");
  });
});
