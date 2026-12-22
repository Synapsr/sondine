import type { AnalysisStatus, EpisodeDetail } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { finalPass } from "./final-pass";

// Messages resolve to English in tests.

const NOW = Date.UTC(2026, 11, 3, 13, 0, 0);
const MIN = 60_000;

const idle: AnalysisStatus = {
  worker: "absent",
  automaticStart: "idle",
  queued: { requested: 0, conversations: 0, moments: 1, media: 0, traces: 0 },
  tracesBatched: false,
  running: null,
  waitingFor: [],
  waitingEpisodeId: null,
  server: { waitingFor: [], dictationsWaitingFor: [] },
  requests: [],
  retryAtMs: null,
  lastError: null,
  models: [],
};
const episode = {
  id: 7,
  state: "closed",
  analysisState: "queued",
  context: "in_person",
  size: "moment",
} as const;
type Job = NonNullable<EpisodeDetail["job"]>;
const queued = (job: Partial<Job> = {}): Job => ({
  state: "queued",
  failure: null,
  notBeforeMs: null,
  ...job,
});
/** The server's jobs paused until `untilMs`, for `reason`. */
const paused = (
  reason: "server-failing" | "server-offline",
  untilMs: number,
  waitingEpisodeId = 7,
): AnalysisStatus => ({
  ...idle,
  waitingFor: [reason],
  waitingEpisodeId,
  server: { waitingFor: [reason], dictationsWaitingFor: [] },
  retryAtMs: untilMs,
});

describe("where an episode's final transcript stands", () => {
  it("gives the later of the job's delay and the server's pause, with the pause's reason", () => {
    // The job may go at 13:01, but the server's jobs wait until 13:10.
    const pass = finalPass(
      { episode, job: queued({ failure: "server_engine", notBeforeMs: NOW + MIN }) },
      paused("server-failing", NOW + 10 * MIN),
      NOW,
    );
    expect(pass).toEqual({
      kind: "waiting",
      reason: "the server cannot transcribe right now",
      failure: "server_engine",
      retryAtMs: NOW + 10 * MIN,
    });
  });

  it("gives one time, the later, when the Mac waits for memory until after the job's delay", () => {
    // On this Mac: the job may go at 13:01, the queue tries again at 13:10.
    const memory: AnalysisStatus = {
      ...idle,
      server: null,
      waitingFor: ["retry-later"],
      waitingEpisodeId: 7,
      retryAtMs: NOW + 10 * MIN,
    };
    const pass = finalPass(
      { episode, job: queued({ failure: "crashed", notBeforeMs: NOW + MIN }) },
      memory,
      NOW,
    );
    expect(pass).toEqual({
      kind: "waiting",
      reason: "trying again soon",
      failure: "crashed",
      retryAtMs: NOW + 10 * MIN,
    });
  });

  it("gives the job's delay when it is the later one", () => {
    const pass = finalPass(
      { episode, job: queued({ failure: "crashed", notBeforeMs: NOW + 20 * MIN }) },
      paused("server-offline", NOW + 5 * MIN),
      NOW,
    );
    expect(pass).toMatchObject({ kind: "waiting", retryAtMs: NOW + 20 * MIN });
    expect(pass).toMatchObject({ reason: "the server does not answer" });
  });

  it("forgets a time already past, and a failure nothing waits on any more", () => {
    const pass = finalPass(
      { episode, job: queued({ failure: "crashed", notBeforeMs: NOW - MIN }) },
      paused("server-offline", NOW - MIN),
      NOW,
    );
    expect(pass).toMatchObject({ kind: "waiting", retryAtMs: null, failure: null });
  });

  it("says it goes to the server in a moment when nothing holds it", () => {
    expect(finalPass({ episode, job: queued() }, idle, NOW)).toEqual({
      kind: "waiting",
      reason: "goes to the server in a moment",
      failure: null,
      retryAtMs: null,
    });
  });

  it("gives no reason of its own while it waits only for its delay", () => {
    const pass = finalPass(
      { episode, job: queued({ failure: "crashed", notBeforeMs: NOW + 5 * MIN }) },
      idle,
      NOW,
    );
    expect(pass).toEqual({
      kind: "waiting",
      reason: null,
      failure: "crashed",
      retryAtMs: NOW + 5 * MIN,
    });
  });

  it("says it failed, and how, once it failed for good", () => {
    const failed = { ...episode, analysisState: "failed" } as const;
    expect(
      finalPass(
        { episode: failed, job: { ...queued(), state: "failed", failure: "server_engine" } },
        idle,
        NOW,
      ),
    ).toEqual({ kind: "failed", failure: "server_engine" });
  });

  it("says how far it is while it runs", () => {
    const running = { jobId: 1, episodeId: 7, progress: 0.4, startedAtMs: NOW };
    expect(finalPass({ episode, job: queued() }, { ...idle, running }, NOW)).toEqual({
      kind: "running",
      progress: 0.4,
    });
  });

  it("says nothing of an open episode, or one without a job", () => {
    expect(
      finalPass({ episode: { ...episode, state: "open" }, job: queued() }, idle, NOW),
    ).toBeNull();
    const done = { ...episode, analysisState: "complete" } as const;
    expect(finalPass({ episode: done, job: null }, idle, NOW)).toBeNull();
  });
});
