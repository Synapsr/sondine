import type { AnalysisStatus, EpisodeDetail, EpisodeSummary } from "@sondine/api";
import { waitingForOf, waitReasonText } from "../../shared/queue-line";

// Where an episode's transcription stands, from its job and the queue
// (Téo, 2026-12-03: « aucune indication de quand il va être transcrit ou
// pourquoi il ne l'est pas encore »): running, waiting and why, the next try
// when one is set, or failed and what failed. Never a time nobody set, nor
// one already past.

export type FinalPass =
  | { readonly kind: "running"; readonly progress: number | null }
  | {
      readonly kind: "waiting";
      /** Why it waits, in words; null when only its own delay holds it. */
      readonly reason: string | null;
      /** The last failure, while a try after it is set. */
      readonly failure: string | null;
      /**
       * When the next try may start: the later of the job's delay and the
       * pause its queue is in; null when unknown or now.
       */
      readonly retryAtMs: number | null;
    }
  | { readonly kind: "failed"; readonly failure: string | null };

export function finalPass(
  detail: {
    readonly episode: Pick<EpisodeSummary, "id" | "state" | "analysisState" | "context" | "size">;
    readonly job: EpisodeDetail["job"];
  },
  analysis: AnalysisStatus | undefined,
  nowMs = Date.now(),
): FinalPass | null {
  const { episode, job } = detail;
  if (episode.state !== "closed") return null;
  const running = analysis?.running;
  if (running?.episodeId === episode.id || job?.state === "running") {
    return {
      kind: "running",
      progress: running?.episodeId === episode.id ? running.progress : null,
    };
  }
  if (job?.state === "failed" || (job === null && episode.analysisState === "failed")) {
    return { kind: "failed", failure: job?.failure ?? null };
  }
  if (job?.state !== "queued") return null;
  const ahead = (ms: number | null) => (ms !== null && ms > nowMs ? ms : null);
  // A try after a failure waits for its delay: the failure says why.
  const delayed = ahead(job.notBeforeMs);
  const reasons = analysis === undefined ? [] : waitingForOf(analysis, episode);
  const held = reasons.length > 0;
  // The queue's pause or next try holds every job, this one too: one time, the later.
  const paused = analysis !== undefined && held ? ahead(analysis.retryAtMs) : null;
  const times = [delayed, paused].filter((ms) => ms !== null);
  return {
    kind: "waiting",
    // Its words without a time: the one time shown is `retryAtMs`.
    reason:
      analysis !== undefined && (held || delayed === null)
        ? waitReasonText({ ...analysis, retryAtMs: null }, episode)
        : null,
    failure: delayed === null ? null : job.failure,
    retryAtMs: times.length === 0 ? null : Math.max(...times),
  };
}
