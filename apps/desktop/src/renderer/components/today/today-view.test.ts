import type { EpisodeSummary, MomentHour } from "@sondine/api";
import { describe, expect, it } from "vitest";
import {
  dayTags,
  filteredItems,
  hourSummary,
  isEmptyDay,
  isFiltering,
  mergePages,
  NO_FILTER,
  shownTraces,
  timelineItems,
  timelineParts,
} from "./today-view";

const H = 3_600_000;
const DAY = new Date(2026, 10, 5).getTime();

const conversation = (id: number, startedAtMs: number): EpisodeSummary => ({
  id,
  state: "closed",
  context: "in_person",
  size: "conversation",
  sizeProvisional: false,
  analysisState: "complete",
  startedAtMs,
  endedAtMs: startedAtMs + 600_000,
  voicedMs: 300_000,
  firstWords: null,
  speakerCount: 2,
  apps: [],
  people: [],
  recognized: [],
  live: false,
  page: null,
  phone: null,
  alsoRecordedBy: null,
  keptAtMs: null,
  note: false,
  tags: [],
});

const hour = (h: number, previews: string[] = [], untranscribed = 0): MomentHour => ({
  hour: h,
  startMs: DAY + h * H,
  moments: Math.max(previews.length, 1),
  untranscribed,
  previews: previews.map((firstWords, index) => ({ episodeId: 100 + index, firstWords })),
  apps: [],
});

const keys = (items: ReturnType<typeof timelineItems>) =>
  items.map((item) =>
    item.kind === "hour" ? `${item.hour.hour}h` : `${item.kind[0]}${item.episode.id}`,
  );

describe("today's timeline", () => {
  it("interleaves conversations and hours, a conversation above the hour it started in", () => {
    const conversations = [
      conversation(3, DAY + 16 * H + 31 * 60_000),
      conversation(2, DAY + 15 * H + 2 * 60_000),
      conversation(1, DAY + 16 * H),
    ];
    const hours = [hour(16), hour(15), hour(14)];
    expect(keys(timelineItems(conversations, hours, true))).toEqual([
      "c3",
      "c1",
      "16h",
      "c2",
      "15h",
      "14h",
    ]);
  });

  it("holds back hours older than the conversations loaded so far", () => {
    const conversations = [conversation(9, DAY + 15 * H + 2 * 60_000)];
    const hours = [hour(16), hour(15), hour(14)];
    expect(keys(timelineItems(conversations, hours, false))).toEqual(["16h", "c9"]);
    expect(keys(timelineItems([], hours, true))).toEqual(["16h", "15h", "14h"]);
  });

  it("puts media and dictations in the same thread, held back like hours", () => {
    const conversations = [conversation(1, DAY + 15 * H)];
    const shorts = [
      conversation(7, DAY + 16 * H),
      conversation(8, DAY + 15 * H),
      conversation(9, DAY + 9 * H),
    ];
    expect(keys(timelineItems(conversations, [hour(15)], true, shorts))).toEqual([
      "s7",
      "c1",
      "s8",
      "15h",
      "s9",
    ]);
    expect(keys(timelineItems(conversations, [], false, shorts))).toEqual(["s7", "c1", "s8"]);
  });

  it("merges pages without repeating an episode", () => {
    const a = conversation(1, DAY);
    const b = conversation(2, DAY + H);
    expect(mergePages([[b, a], [a]]).map((episode) => episode.id)).toEqual([2, 1]);
  });

  it("previews an hour, or says nothing in it has text yet", () => {
    expect(
      hourSummary(hour(14, ["On décale à 15 h ?", "Tu peux me renvoyer le lien ?"], 1)),
    ).toEqual({
      kind: "previews",
      texts: ["On décale à 15 h ?", "Tu peux me renvoyer le lien ?"],
      untranscribed: 1,
    });
    expect(hourSummary(hour(16, [], 2))).toEqual({ kind: "untranscribed" });
  });

  it("cuts the timeline into evening, afternoon and morning, newest first", () => {
    const items = timelineItems(
      [conversation(1, DAY + 9 * H), conversation(2, DAY + 14 * H), conversation(3, DAY + 19 * H)],
      [hour(10, ["clés"])],
      true,
    );
    expect(timelineParts(items).map((part) => [part.part, part.items.length])).toEqual([
      ["evening", 1],
      ["afternoon", 1],
      ["morning", 2],
    ]);
  });
});

const ids = (list: ReturnType<typeof filteredItems>) =>
  list.map((item) => (item.kind === "hour" ? "h" : item.episode.id));

describe("the day's filter", () => {
  const call = { ...conversation(1, DAY + 9 * H), context: "call" as const, tags: ["café"] };
  const met = { ...conversation(2, DAY + 10 * H), tags: ["idées"] };
  const video = {
    ...conversation(3, DAY + 11 * H),
    context: "media" as const,
    size: "moment" as const,
  };
  const noon: MomentHour = {
    hour: 12,
    startMs: DAY + 12 * H,
    moments: 2,
    untranscribed: 0,
    previews: [],
    apps: [],
  };
  const items = timelineItems([call, met], [noon], true, [video]);

  it("keeps everything without a filter", () => {
    expect(ids(filteredItems(items, NO_FILTER))).toEqual(["h", 3, 2, 1]);
  });

  it("keeps the kinds chosen", () => {
    expect(ids(filteredItems(items, { kinds: ["calls"], tags: [] }))).toEqual([1]);
    expect(ids(filteredItems(items, { kinds: ["in_person"], tags: [] }))).toEqual([2]);
    expect(ids(filteredItems(items, { kinds: ["moments"], tags: [] }))).toEqual(["h"]);
    expect(ids(filteredItems(items, { kinds: ["conversations"], tags: [] }))).toEqual([2, 1]);
    expect(ids(filteredItems(items, { kinds: ["media", "calls"], tags: [] }))).toEqual([3, 1]);
  });

  it("keeps the episodes with one of the tags, and no hour of moments", () => {
    expect(ids(filteredItems(items, { kinds: [], tags: ["café", "idées"] }))).toEqual([2, 1]);
    expect(ids(filteredItems(items, { kinds: ["calls"], tags: ["idées"] }))).toEqual([]);
  });

  it("says a filter is on only when a kind or a tag is chosen", () => {
    expect(isFiltering(NO_FILTER)).toBe(false);
    expect(isFiltering({ kinds: ["calls"], tags: [] })).toBe(true);
    expect(isFiltering({ kinds: [], tags: ["café"] })).toBe(true);
  });

  it("lists the day's tags once each", () => {
    expect(dayTags([call, met, { ...met, id: 4 }])).toEqual(["café", "idées"]);
  });
});

describe("shownTraces", () => {
  // 5 notification dings of a video app, 2 « ok » to a dictation app, 3 elsewhere.
  const day = { traces: 10, tracesOf: { media: 5, dictations: 2 } };
  const all = { media: true, dictations: true, traces: true };

  it("counts every kind the menu shows, without a filter", () => {
    expect(shownTraces(day, NO_FILTER, all)).toEqual({
      kinds: ["media", "dictations", "other"],
      count: 10,
    });
    expect(shownTraces(day, NO_FILTER, { media: false, dictations: false, traces: true })).toEqual({
      kinds: ["other"],
      count: 3,
    });
  });

  it("counts only the media's traces under « Vidéos et musique », whatever the menu hides", () => {
    const media = { kinds: ["media" as const], tags: [] };
    expect(shownTraces(day, media, { media: false, dictations: true, traces: true })).toEqual({
      kinds: ["media"],
      count: 5,
    });
  });

  it("counts the others with moments, and none under conversations or a tag", () => {
    expect(shownTraces(day, { kinds: ["moments", "dictations"], tags: [] }, all).count).toBe(5);
    expect(shownTraces(day, { kinds: ["conversations"], tags: [] }, all).count).toBe(0);
    expect(shownTraces(day, { kinds: [], tags: ["idées"] }, all).count).toBe(0);
  });

  it("counts none while « Afficher les traces » is off, whatever the filter chose", () => {
    const off = { ...all, traces: false };
    expect(shownTraces(day, NO_FILTER, off)).toEqual({ kinds: [], count: 0 });
    expect(shownTraces(day, { kinds: ["media"], tags: [] }, off).count).toBe(0);
  });
});

describe("isEmptyDay", () => {
  const hidden = { media: false, dictations: false, traces: true };

  it("keeps a lone media or dictation trace the filter chose, the menu hiding its kind", () => {
    const media = { traces: 1, tracesOf: { media: 1, dictations: 0 } };
    const dictation = { traces: 1, tracesOf: { media: 0, dictations: 1 } };
    expect(isEmptyDay([], media, { kinds: ["media"], tags: [] }, hidden)).toBe(false);
    expect(isEmptyDay([], dictation, { kinds: ["dictations"], tags: [] }, hidden)).toBe(false);
    expect(isEmptyDay([], media, NO_FILTER, hidden)).toBe(true);
  });

  it("is empty with traces alone while they are not shown", () => {
    const traces = { traces: 4, tracesOf: { media: 0, dictations: 0 } };
    expect(isEmptyDay([], traces, NO_FILTER, { ...hidden, traces: false })).toBe(true);
    expect(isEmptyDay([], traces, NO_FILTER, hidden)).toBe(false);
  });
});
