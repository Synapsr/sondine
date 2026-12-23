import { DayJsonV3, TranscriptJsonV3, type EpisodeDetail } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { clock } from "../../lib/labels";
import { dayDocument, excerptDocument, transcriptDocument } from "./transcript-export";

// Messages resolve to English in tests (no chosen or Mac language).

const START = Date.UTC(2026, 10, 6, 13, 5, 0);

const segment = (id: number, speakerLabel: string | null, atS: number, text: string) => ({
  id,
  trackRunId: 1,
  startMs: START + atS * 1000,
  endMs: START + atS * 1000 + 1_500,
  speakerLabel,
  self: speakerLabel === "mic/0/1",
  text,
  lang: "fr",
  edited: false,
  highlights: [],
  app: null,
  mediaMs: null,
});

const detail = (segments: EpisodeDetail["segments"]): EpisodeDetail => ({
  episode: {
    id: 7,
    state: "closed",
    context: "call",
    size: "conversation",
    sizeProvisional: false,
    analysisState: "complete",
    startedAtMs: START,
    endedAtMs: START + 600_000,
    voicedMs: 300_000,
    firstWords: null,
    speakerCount: 2,
    apps: [{ bundleId: "us.zoom.xos", name: "zoom.us" }],
    people: [],
    recognized: [],
    live: false,
    page: null,
    phone: null,
    alsoRecordedBy: null,
    keptAtMs: null,
    note: false,
    tags: [],
  },
  kindOverride: null,
  requested: false,
  job: null,
  recognized: true,
  neighbours: { previous: null, next: null },
  tracks: [],
  speakers: [
    {
      label: "mic/0/1",
      ordinal: 1,
      voicedMs: 3_000,
      trackKind: "input",
      self: true,
      person: null,
      recognized: null,
      suggestion: null,
    },
    {
      label: "sys/0/1",
      ordinal: 2,
      voicedMs: 1_500,
      trackKind: "app",
      self: false,
      person: null,
      recognized: null,
      suggestion: null,
    },
  ],
  segments,
  context: [],
  privacy: { zones: [], kept: false, audioGone: false, noText: false },
  sameMoments: [],
  analysis: null,
});

const call = detail([
  segment(1, "mic/0/1", 1, "Bonjour, on commence ?"),
  segment(2, "mic/0/1", 3, "Le *budget* d'abord."),
  segment(3, "sys/0/1", 65.25, "D'accord --> <je note>."),
]);

describe("transcript export", () => {
  it("writes Markdown turns with their voice and offset, markup escaped", () => {
    const text = transcriptDocument(call, "md", null) ?? "";
    const [heading, blank, meta, ...turns] = text.split("\n");
    expect(heading).toMatch(/^# .*2026 · /u);
    expect(blank).toBe("");
    expect(meta).toBe("10 min · Call · zoom.us");
    expect(turns).toEqual([
      "",
      "**Me** · 00:01",
      "Bonjour, on commence ? Le \\*budget\\* d'abord.",
      "",
      "**Voice 1** · 01:05",
      "D'accord --\\> \\<je note\\>.",
      "",
    ]);
  });

  it("times SRT cues on the audio's first sample, one per segment", () => {
    expect(transcriptDocument(call, "srt", START - 500)).toBe(
      [
        "1",
        "00:00:01,500 --> 00:00:03,000",
        "Me: Bonjour, on commence ?",
        "",
        "2",
        "00:00:03,500 --> 00:00:05,000",
        "Me: Le *budget* d'abord.",
        "",
        "3",
        "00:01:05,750 --> 00:01:07,250",
        "Voice 1: D'accord → <je note>.",
        "",
      ].join("\n"),
    );
  });

  it("writes WebVTT voices and escapes the text", () => {
    const text = transcriptDocument(call, "vtt", null) ?? "";
    expect(text.startsWith("WEBVTT\n\n00:00:01.000 --> 00:00:02.500\n<v Me>Bonjour")).toBe(true);
    expect(text).toContain("00:01:05.250 --> 00:01:06.750\n<v Voice 1>D'accord → &lt;je note&gt;.");
  });

  it("writes JSON that validates against sondine.transcript/3", () => {
    const text =
      transcriptDocument(
        detail([
          { ...segment(1, "mic/0/1", 2, "Bonjour  à   tous"), edited: true },
          segment(2, "sys/0/1", 5, "Salut"),
        ]),
        "json",
        null,
      ) ?? "";
    const parsed = TranscriptJsonV3.parse(JSON.parse(text));
    expect(parsed.episode).toMatchObject({ id: 7, startedAt: "2026-11-06T13:05:00.000Z" });
    expect(parsed.speakers.map((speaker) => [speaker.label, speaker.name, speaker.self])).toEqual([
      ["mic/0/1", "Me", true],
      ["sys/0/1", "Voice 1", false],
    ]);
    expect(parsed.segments[0]).toMatchObject({
      start: "2026-11-06T13:05:02.000Z",
      offsetMs: 2_000,
      speaker: "mic/0/1",
      text: "Bonjour à tous",
      edited: true,
    });
  });

  it("puts a day's transcripts in one document, in time order, in Markdown or JSON", () => {
    const morning = detail([segment(1, "mic/0/1", 2, "Bonjour")]);
    const later = {
      ...detail([segment(2, "sys/0/1", 5, "Plus tard")]),
      episode: { ...morning.episode, id: 8, startedAtMs: START + 3_600_000, endedAtMs: null },
    };
    const empty = {
      ...detail([segment(3, null, 1, "   ")]),
      episode: { ...morning.episode, id: 9 },
    };
    const md = dayDocument("2026-11-06", [later, empty, morning], "md") ?? "";
    expect(md.indexOf("Bonjour")).toBeLessThan(md.indexOf("Plus tard"));
    expect(md.match(/^## /gmu)).toHaveLength(2);
    const json = DayJsonV3.parse(
      JSON.parse(dayDocument("2026-11-06", [later, morning], "json") ?? ""),
    );
    expect(json.episodes.map((episode) => episode.episode.id)).toEqual([7, 8]);
    expect(dayDocument("2026-11-06", [empty], "md")).toBeNull();
  });

  it("takes the context the user added, as text: notes, links, files by name", () => {
    const withContext: EpisodeDetail = {
      ...call,
      context: [
        {
          id: 1,
          kind: "note",
          addedAtMs: START + 700_000,
          atMs: START,
          segmentId: null,
          pinned: false,
          text: "Ordre du *jour*",
          title: null,
          file: null,
          annotation: null,
        },
        {
          id: 2,
          kind: "link",
          addedAtMs: START + 701_000,
          atMs: START + 3_000,
          segmentId: 2,
          pinned: true,
          text: "https://example.com/a (b)",
          title: "Budget",
          file: null,
          annotation: null,
        },
        {
          id: 3,
          kind: "image",
          addedAtMs: START + 702_000,
          atMs: START,
          segmentId: null,
          pinned: false,
          text: "",
          title: "capture.png",
          file: {
            mediaType: "image/png",
            bytes: 2_048,
            preview: "sondine-media://context/3?v=0123456789abcdef",
            transcript: null,
          },
          annotation: null,
        },
      ],
    };
    const md = transcriptDocument(withContext, "md", null) ?? "";
    expect(md).toContain("## Context\n\n- Ordre du \\*jour\\*\n");
    expect(md).toMatch(/- \d.* · \[Budget\]\(https:\/\/example\.com\/a%20%28b%29\)/u);
    expect(md).toContain("- capture.png (image/png, 2");
    expect(md).not.toContain("sondine-media");
    const json = TranscriptJsonV3.parse(
      JSON.parse(transcriptDocument(withContext, "json", null) ?? ""),
    );
    expect(json.context.map((item) => [item.kind, item.pinnedAt !== null])).toEqual([
      ["note", false],
      ["link", true],
      ["image", false],
    ]);
    expect(json.context[2]?.file).toEqual({ mediaType: "image/png", bytes: 2_048 });
  });

  it("takes an annotation by its length, keyframes, what was said and marks; never its files (ADR 065)", () => {
    const annotated: EpisodeDetail = {
      ...call,
      context: [
        {
          id: 4,
          kind: "annotation",
          addedAtMs: START + 60_000,
          atMs: START + 2_000,
          segmentId: 1,
          pinned: true,
          text: "",
          title: "Annotation",
          file: null,
          annotation: {
            durationMs: 47_000,
            aspect: 1.6,
            filmExpired: false,
            moments: [
              { startMs: 0, durationMs: 10_000 },
              { startMs: 20_000, durationMs: 27_000 },
            ],
            pieces: [
              {
                url: "sondine-media://context/4?v=0123456789abcdef",
                startMs: 0,
                durationMs: 10_000,
                aspect: 1.6,
              },
              {
                url: "sondine-media://context/4?v=1123456789abcdef",
                startMs: 20_000,
                durationMs: 27_000,
                aspect: 1.6,
              },
            ],
            strokes: [{ t0: 100, t1: 300, pts: [1, 2, 0] }],
            keyframes: [
              {
                index: 1,
                tMs: 0,
                image: "sondine-media://context/4?v=2123456789abcdef",
                said: null,
              },
              { index: 2, tMs: 40_000, image: null, said: "là" },
            ],
            sheet: "sondine-media://context/4?v=3123456789abcdef",
            marks: [
              {
                shape: "circle",
                tMs: 2_000,
                description: "circled region x 0.30–0.41, y 0.25–0.32",
              },
            ],
          },
        },
      ],
    };
    const md = transcriptDocument(annotated, "md", null) ?? "";
    expect(md).toMatch(
      /- \d.* · Annotation \(2 moments\)\n {2}- #1 \(0:00\) .+\n {2}- #2 \(0:40\) là\n {2}- Circle \(0:02\)\n/u,
    );
    expect(md).not.toContain("sondine-media");
    expect(md).not.toContain("x 0.30");
    const json = TranscriptJsonV3.parse(
      JSON.parse(transcriptDocument(annotated, "json", null) ?? ""),
    );
    expect(json.schema).toBe("sondine.transcript/3");
    expect(json.context[0]?.annotation).toMatchObject({
      durationMs: 47_000,
      filmExpired: false,
      moments: [{ durationMs: 10_000 }, { durationMs: 27_000 }],
      marks: ["circled region x 0.30–0.41, y 0.25–0.32"],
      keyframes: [{ index: 1 }, { index: 2, said: ["là"] }],
    });
    expect(json.context[0]?.annotation?.keyframes[0]?.said.length).toBeGreaterThan(0);
    expect(JSON.stringify(json)).not.toContain("sondine-media");
  });

  it("has nothing to take without words", () => {
    expect(transcriptDocument(detail([]), "md", null)).toBeNull();
    expect(transcriptDocument(detail([segment(1, null, 0, "  ")]), "srt", null)).toBeNull();
  });
});

describe("excerpt document", () => {
  // Inès is only recognized (ADR 030): what leaves the app keeps her voice's number.
  const recognized = {
    ...call,
    speakers: call.speakers.map((speaker) =>
      speaker.label === "sys/0/1"
        ? {
            ...speaker,
            recognized: {
              person: { id: 4, name: "Inès", self: false },
              similarity: 0.9,
              confidence: 0.995,
              references: 3,
              dictations: 0,
              reads: 0,
            },
          }
        : speaker,
    ),
  };
  // The clock as the window writes it in the user's language (« 14:05 », "2:05 PM").
  const time = clock;

  it("writes each turn at its clock time, a recognized voice by its number, markup escaped", () => {
    const text = excerptDocument([{ title: "Le *budget*", detail: recognized }], "Excerpt") ?? "";
    const [heading, when, ...turns] = text.split("\n");
    expect(heading).toBe("## Le \\*budget\\*");
    expect(when).toMatch(/2026 · /u);
    expect(turns).toEqual([
      "",
      `**Me** · ${time(START + 1_000)}`,
      "Bonjour, on commence ? Le \\*budget\\* d'abord.",
      "",
      `**Voice 1** · ${time(START + 65_250)}`,
      "D'accord --\\> \\<je note\\>.",
      "",
    ]);
    expect(text).not.toContain("Inès");
  });

  it("puts every passage with its own title, date and times, untitled ones under the fallback", () => {
    const later = detail([segment(9, "sys/0/1", 300, "Dernier point.")]);
    const text = excerptDocument(
      [
        { title: "Budget", detail: call },
        { title: null, detail: later },
      ],
      "Excerpt",
    );
    expect(text?.match(/^## /gmu)).toHaveLength(2);
    expect(text).toContain("\n\n## Excerpt\n");
    expect(text?.match(/2026 · /gu)).toHaveLength(2);
    expect(excerptDocument([{ title: "Vide", detail: detail([]) }], "Excerpt")).toBeNull();
  });
});
