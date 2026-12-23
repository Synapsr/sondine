import { agentTools, type AgentTool } from "@sondine/api";
import { describe, expect, it } from "vitest";
import {
  readsOf,
  agentOutput,
  CONTEXT_NOTE_CHARS,
  fitText,
  fittingWindow,
  MAX_FILE_CHARS,
  MAX_IMAGE_CHARS,
  MAX_RESULT_CHARS,
  overlaps,
  segmentForAgent,
  unknownFieldsMessage,
  type TranscriptWindow,
} from "./agent-tools";

const tool = (name: string): AgentTool => {
  const found = agentTools().find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(name);
  return found;
};

const item = (text: string, preview: string | null) => ({
  id: 1,
  kind: preview === null ? "note" : "image",
  text,
  title: null,
  file: preview === null ? null : { mediaType: "image/heic", bytes: 10, preview },
});

describe("agent output", () => {
  it("cuts long notes in get_episode and drops the window's preview address", () => {
    const { json, attachment } = agentOutput(tool("get_episode"), {
      context: [item("n".repeat(CONTEXT_NOTE_CHARS + 5), null), item("", "sondine-media://x")],
    });
    expect(attachment).toBeNull();
    const [note, picture] = (json as { context: Record<string, unknown>[] }).context;
    expect(note?.["textTruncated"]).toBe(true);
    expect(String(note?.["text"]).length).toBe(CONTEXT_NOTE_CHARS + 1);
    expect(JSON.stringify(picture)).not.toContain("sondine-media");
  });

  it("gives agents a commitment's brief as its title, never its context", () => {
    const brief = {
      status: "written",
      title: "Envoyer le devis de la cuisine",
      context: "Le devis attendu depuis lundi.",
      citations: [],
    };
    for (const name of ["get_journal", "list_commitments"] as const) {
      const { json } = agentOutput(tool(name), {
        conversations: [{ commitments: [{ id: 1, brief }] }],
        commitments: [
          { id: 2, brief },
          { id: 3, brief: null },
        ],
      });
      expect(JSON.stringify(json)).toContain("Envoyer le devis de la cuisine");
      expect(JSON.stringify(json)).not.toContain("attendu depuis lundi");
    }
  });

  it("sends get_context_item's image apart from its JSON, within its budget", () => {
    const output = {
      episodeId: 4,
      item: item("", "sondine-media://context/1?v=0123456789abcdef"),
      content: null,
      image: { mediaType: "image/jpeg", data: "AAAA" },
      file: null,
    };
    const { json, attachment } = agentOutput(tool("get_context_item"), output);
    expect(attachment).toEqual({ kind: "image", data: "AAAA", mimeType: "image/jpeg" });
    expect(JSON.stringify(json)).not.toContain("AAAA");
    expect(JSON.stringify(json)).not.toContain("sondine-media");
    const huge = {
      ...output,
      image: { mediaType: "image/jpeg", data: "A".repeat(MAX_IMAGE_CHARS + 1) },
    };
    expect(agentOutput(tool("get_context_item"), huge).attachment).toBeNull();
  });

  it("sends any other file as it is, as an embedded resource, within its budget", () => {
    const output = {
      episodeId: 4,
      item: { id: 2, kind: "file", text: "", title: "plan.pdf", file: null },
      content: null,
      image: null,
      file: { mediaType: "application/pdf", data: "JVBERi0=" },
    };
    const { json, attachment } = agentOutput(tool("get_context_item"), output);
    expect(attachment).toEqual({
      kind: "resource",
      data: "JVBERi0=",
      mimeType: "application/pdf",
    });
    expect(json).toMatchObject({ fileSentAs: "embedded resource" });
    expect(JSON.stringify(json)).not.toContain("JVBERi0=");
    const huge = {
      ...output,
      file: { mediaType: "application/pdf", data: "A".repeat(MAX_FILE_CHARS + 1) },
    };
    expect(agentOutput(tool("get_context_item"), huge).attachment).toBeNull();
  });
});

describe("text files for agents", () => {
  it("cuts a text file's text until the result fits, escaping included", () => {
    const output = {
      episodeId: 4,
      item: item("", null),
      content: { text: '"\n'.repeat(60_000), truncated: false },
      image: null,
    };
    const body = fitText(output, JSON.stringify);
    expect(body.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    const parsed = JSON.parse(body) as { content: { text: string; truncated: boolean } };
    expect(parsed.content.truncated).toBe(true);
    expect(parsed.content.text.length).toBeGreaterThan(10_000);
    // Short text is left alone.
    const short = { ...output, content: { text: "court", truncated: false } };
    expect(fitText(short, JSON.stringify)).toBe(JSON.stringify(short));
  });
});

describe("a transcript too long for one answer", () => {
  const T0 = 1_800_000_000_000;
  const segment = (
    index: number,
    chars: number,
    startMs = T0 + index * 4_000,
    endMs = startMs + 3_500,
  ) => ({
    id: index + 1,
    startMs,
    endMs,
    speaker: "S1",
    text: "x".repeat(chars),
  });
  type Segment = ReturnType<typeof segment>;
  /** What get_episode sends for a window, as api-services' `excerpt` cuts it. */
  const sent = (output: { segments: Segment[] }, fromMs: number, toMs: number) => ({
    ...output,
    segments: output.segments.filter((s) => overlaps(s, fromMs, toMs)),
  });
  const fits = (window: TranscriptWindow | null) => {
    if (window?.kind !== "fits") throw new Error(`no window that fits: ${JSON.stringify(window)}`);
    return window;
  };

  it("names a window whose answer fits as get_episode sends it, even in a dense half hour", () => {
    // 450 segments in half an hour, about 300 characters each: 30 minutes do not fit.
    const output = {
      episode: { id: 4 },
      segments: Array.from({ length: 450 }, (_, index) => segment(index, 260)),
    };
    expect(JSON.stringify(output).length).toBeGreaterThan(MAX_RESULT_CHARS);
    const window = fits(fittingWindow(output, JSON.stringify));
    expect(window.fromMs).toBe(T0);
    const answer = sent(output, window.fromMs, window.toMs);
    expect(answer.segments.length).toBeGreaterThan(100);
    expect(answer.segments.length).toBeLessThan(450);
    expect(JSON.stringify(answer).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    // Following the advice goes forward, and the next window fits too.
    const next = fits(
      fittingWindow(
        sent(output, window.toMs, window.toMs + 30 * 60_000),
        JSON.stringify,
        window.toMs,
      ),
    );
    expect(next.fromMs).toBe(window.toMs);
    expect(next.toMs).toBeGreaterThan(window.toMs);
    expect(JSON.stringify(sent(output, next.fromMs, next.toMs)).length).toBeLessThanOrEqual(
      MAX_RESULT_CHARS,
    );
  });

  it("counts the segments that overlap the window, not only those that start in it", () => {
    // Three long segments that overlap one another, 44,000 characters each: a window
    // reaching the second one's start already sends the first two.
    const output = {
      episode: { id: 4 },
      segments: [
        segment(0, 44_000, T0, T0 + 60_000),
        segment(1, 44_000, T0 + 10_000, T0 + 70_000),
        segment(2, 44_000, T0 + 20_000, T0 + 80_000),
      ],
    };
    const window = fits(fittingWindow(output, JSON.stringify));
    const answer = sent(output, window.fromMs, window.toMs);
    expect(JSON.stringify(answer).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(answer.segments.map((s) => s.id)).toEqual([1, 2]);
    // From there all three overlap the start: no window cuts them, so the advice
    // is to go on where the first one ends, which sends the third.
    const there = sent(output, window.toMs, T0 + 30 * 60_000);
    const next = fittingWindow(there, JSON.stringify, window.toMs);
    expect(next).toEqual({
      kind: "indivisible",
      atMs: window.toMs,
      segments: 3,
      skipToMs: T0 + 60_000,
    });
    const after = fits(fittingWindow(there, JSON.stringify, T0 + 60_000));
    const last = sent(output, after.fromMs, after.toMs);
    expect(last.segments.map((s) => s.id)).toEqual([2, 3]);
    expect(JSON.stringify(last).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
  });

  it("says segments said at the same instant cannot be cut, and where to go on", () => {
    // Three voices at the same instant, too long together: no window separates them.
    const output = {
      episode: { id: 4 },
      segments: [
        segment(0, 44_000, T0, T0 + 5_000),
        segment(1, 44_000, T0, T0 + 6_000),
        segment(2, 44_000, T0, T0 + 4_000),
        segment(3, 100, T0 + 9_000, T0 + 10_000),
      ],
    };
    expect(fittingWindow(output, JSON.stringify)).toEqual({
      kind: "indivisible",
      atMs: T0,
      segments: 3,
      // Where the shortest ends, the two others fit together.
      skipToMs: T0 + 4_000,
    });
    const after = fits(fittingWindow(output, JSON.stringify, T0 + 4_000));
    const answer = sent(output, after.fromMs, after.toMs);
    expect(answer.segments.map((s) => s.id)).toEqual([1, 2, 4]);
    expect(JSON.stringify(answer).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
  });

  it("sends a passage between nine tenths of the limit and the limit, rather than skip it", () => {
    // The first segment alone weighs about 95,000 characters: over the comfort
    // of nine tenths, under the limit. The whole answer is over the limit.
    const output = {
      episode: { id: 4 },
      segments: [segment(0, 94_950), segment(1, 10_000)],
    };
    const first = sent(output, T0, T0 + 4_000);
    expect(JSON.stringify(first).length).toBeGreaterThan(MAX_RESULT_CHARS * 0.9);
    expect(JSON.stringify(first).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(JSON.stringify(output).length).toBeGreaterThan(MAX_RESULT_CHARS);
    const window = fits(fittingWindow(output, JSON.stringify));
    const answer = sent(output, window.fromMs, window.toMs);
    expect(answer.segments.map((s) => s.id)).toEqual([1]);
    expect(JSON.stringify(answer).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    // And a skip goes no further than needed: only what cannot go is left out.
    const stuck = {
      episode: { id: 4 },
      segments: [segment(0, MAX_RESULT_CHARS), segment(1, 94_950), segment(2, 10)],
    };
    const skipped = fittingWindow(stuck, JSON.stringify);
    expect(skipped).toMatchObject({ kind: "indivisible", skipToMs: stuck.segments[0]!.endMs });
    const after = fits(fittingWindow(stuck, JSON.stringify, stuck.segments[0]!.endMs));
    const rest = sent(stuck, after.fromMs, after.toMs);
    expect(rest.segments.map((s) => s.id)).toEqual([2, 3]);
    expect(JSON.stringify(rest).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
  });

  it("says one segment too long by itself cannot be cut, never a window in minutes", () => {
    const huge = { episode: { id: 4 }, segments: [segment(0, MAX_RESULT_CHARS)] };
    expect(fittingWindow(huge, JSON.stringify)).toEqual({
      kind: "indivisible",
      atMs: T0,
      segments: 1,
      skipToMs: null,
    });
    expect(fittingWindow({ segments: [] }, JSON.stringify)).toBeNull();
  });

  it("never names a window longer than get_episode takes", () => {
    const sparse = {
      episode: { id: 4 },
      segments: Array.from({ length: 1_000 }, (_, index) => segment(index, 10)),
    };
    const window = fits(fittingWindow(sparse, JSON.stringify));
    expect(window.toMs - window.fromMs).toBeLessThanOrEqual(30 * 60_000);
  });
});

describe("what an answer carries of Sondine", () => {
  it("finds episodes, people and items of context by their shape, wherever they sit", () => {
    const summary = (id: number, people: { id: number; name: string }[] = []) => ({
      id,
      state: "closed",
      startedAtMs: 1,
      people,
    });
    const search = {
      episodes: [
        {
          episode: summary(4, [{ id: 9, name: "Marie" }]),
          hits: [{ segmentId: 1 }],
          contextHits: [{ itemId: 30, kind: "note" }],
        },
      ],
      total: 1,
    };
    expect(readsOf(search)).toEqual({ episodes: [4], people: [9], items: [30] });
    // An annotation read is a read of its item too (ADR 065): its discussion goes with it.
    expect(readsOf({ item: { id: 31, kind: "annotation", addedAtMs: 1 } }).items).toEqual([31]);
    expect(readsOf({ itemId: 32, kind: "annotation" }).items).toEqual([32]);
    const day = {
      momentHours: [{ previews: [{ episodeId: 5, firstWords: "bonjour" }] }],
      ongoing: [summary(6)],
    };
    expect(readsOf(day)).toEqual({ episodes: [5, 6], people: [], items: [] });
    const episode = {
      episode: summary(7),
      speakers: [{ label: "S1", person: { id: 11, name: "Paul" } }],
      context: [{ id: 31, kind: "note", addedAtMs: 1, text: "devis" }],
    };
    expect(readsOf(episode)).toEqual({ episodes: [7], people: [11], items: [31] });
    // A journal's items are not items of context; its citations name episodes.
    const journal = {
      conversations: [
        {
          episodeId: 8,
          lines: [{ itemId: 31, kind: "event", citations: [{ episodeId: 9, segmentId: 2 }] }],
        },
      ],
    };
    expect(readsOf(journal)).toEqual({ episodes: [8, 9], people: [], items: [] });
    expect(readsOf({ summary: { person: { id: 12, name: "Léa" } }, episodes: [] })).toEqual({
      episodes: [],
      people: [12],
      items: [],
    });
    expect(readsOf(null)).toEqual({ episodes: [], people: [], items: [] });
  });

  it("gives agents an annotation's times, marks and keyframes, never its files or ink", () => {
    const annotation = {
      durationMs: 30_000,
      aspect: 1.6,
      filmExpired: false,
      moments: [
        { startMs: 0, durationMs: 10_000 },
        { startMs: 20_000, durationMs: 10_000 },
      ],
      pieces: [
        {
          url: "sondine-media://context/9?v=1123456789abcdef",
          startMs: 0,
          durationMs: 10_000,
          aspect: 1.6,
        },
        {
          url: "sondine-media://context/9?v=2123456789abcdef",
          startMs: 20_000,
          durationMs: 10_000,
          aspect: 1.6,
        },
      ],
      strokes: [{ t0: 100, t1: 300, pts: [1, 2, 0] }],
      keyframes: [
        {
          index: 1,
          tMs: 2_000,
          image: "sondine-media://context/9?v=3123456789abcdef",
          said: "ici",
        },
        { index: 2, tMs: 25_000, image: null, said: "là" },
      ],
      sheet: "sondine-media://context/9?v=4123456789abcdef",
      marks: [
        { shape: "circle", tMs: 2_000, description: "circled region x 0.30–0.41, y 0.25–0.32" },
      ],
    };
    const { json } = agentOutput(tool("get_episode"), {
      segments: [
        { startMs: 1_001_000, endMs: 1_003_000, text: "Regardez ici", speakerLabel: "mic/0/1" },
      ],
      context: [{ id: 9, kind: "annotation", atMs: 1_000_000, text: "", file: null, annotation }],
    });
    const [item] = (json as { context: Record<string, unknown>[] }).context;
    expect(item?.["annotation"]).toEqual({
      startMs: 1_000_000,
      endMs: 1_030_000,
      durationMs: 30_000,
      filmExpired: false,
      moments: [
        { atMs: 1_000_000, durationMs: 10_000 },
        { atMs: 1_020_000, durationMs: 10_000 },
      ],
      marks: ["circled region x 0.30–0.41, y 0.25–0.32"],
      keyframes: [
        { index: 1, atMs: 1_002_000, said: [{ speakerLabel: "mic/0/1", text: "Regardez ici" }] },
        { index: 2, atMs: 1_025_000, said: [{ speakerLabel: null, text: "là" }] },
      ],
    });
    expect(JSON.stringify(json)).not.toContain("sondine-media");
    expect(JSON.stringify(json)).not.toContain("pts");
  });
});

describe("unknownFieldsMessage", () => {
  const issues = (name: string, args: unknown) =>
    tool(name)
      .input.safeParse(args, { error: unknownFieldsMessage })
      .error?.issues.map((issue) => issue.message) ?? [];

  it("names the fields a tool takes when a call gives one it does not", () => {
    expect(issues("get_journal", { day: "2026-12-23", episodeId: 4 })).toEqual([
      'Unknown field "episodeId": this tool takes only day.',
    ]);
    // Through its refinements and default, as `search_transcripts` is built.
    expect(issues("search_transcripts", { text: "paiement", speaker: "Camille" })[0]).toMatch(
      /^Unknown field "speaker": this tool takes only text, tag, tags, personId, .*episodeId, limit, offset\.$/u,
    );
  });

  it("leaves Zod's other messages as they are", () => {
    expect(unknownFieldsMessage({ code: "too_small" })).toBeUndefined();
  });

  it("narrows a search to one recording", () => {
    expect(issues("search_transcripts", { text: "paiement", episodeId: 4 })).toEqual([]);
  });
});

describe("segmentForAgent", () => {
  const said = {
    id: 12,
    trackRunId: 3,
    startMs: 1_798_033_207_699,
    endMs: 1_798_033_210_000,
    speakerLabel: "input:BuiltInMicrophoneDevice/1/1",
    self: false,
    text: "Bon, le processeur de paiement, alors.",
    lang: "fr",
    edited: false,
    highlights: [],
    app: { bundleId: "com.hnc.Discord", name: "Discord" },
    mediaMs: 4_200,
  };

  it("keeps what was said, when and by whom, and drops the window's own fields", () => {
    expect(segmentForAgent(said)).toEqual({
      id: 12,
      startMs: 1_798_033_207_699,
      endMs: 1_798_033_210_000,
      speakerLabel: "input:BuiltInMicrophoneDevice/1/1",
      text: "Bon, le processeur de paiement, alors.",
      lang: "fr",
      app: "Discord",
    });
    expect(JSON.stringify(segmentForAgent(said)).length).toBeLessThan(
      JSON.stringify(said).length * 0.75,
    );
  });

  it("says the user, a correction and a search's marks only when there are some", () => {
    expect(
      segmentForAgent({ ...said, self: true, edited: true, highlights: [[0, 3]], app: null }),
    ).toMatchObject({ self: true, edited: true, highlights: [[0, 3]] });
    expect(segmentForAgent({ ...said, app: null })).not.toHaveProperty("app");
  });

  it("sends get_episode's sentences compact, each app in front once with its bundle id", () => {
    const { json } = agentOutput(tool("get_episode"), {
      segments: [said, { ...said, id: 13 }, { ...said, id: 14, app: null }],
      context: [],
    });
    const sent = json as { segments: unknown[]; foregroundApps: unknown[] };
    expect(sent.segments[0]).not.toHaveProperty("trackRunId");
    // What `search_transcripts`'s `foregroundApp` takes, from the name a sentence gives.
    expect(sent.foregroundApps).toEqual([{ bundleId: "com.hnc.Discord", name: "Discord" }]);
  });
});
