import type { AnalysisStatus, EpisodeDetail } from "@sondine/api";
import { waitingForOf, waitReasonText } from "../../shared/queue-line";

// Where an episode's transcription stands, from its job and the queue
// (Téo, 2026-12-03: « aucune indication de quand il va être transcrit ou
// pourquoi il ne l'est pas encore »): running, waiting and why, the next try
// when one is set, or failed and what failed. Never a time nobody set.

export type FinalPass =
  | { readonly kind: "running"; readonly progress: number | null }
  | {
      readonly kind: "waiting";
      /** Why it waits, in words; null when nothing holds it. */
      readonly reason: string | null;
      /** The last failure, while a try after it is set. */
      readonly failure: string | null;
      /** When the next try may start: a retry's delay or the server's pause; null when unknown or now. */
      readonly retryAtMs: number | null;
    }
  | { readonly kind: "failed"; readonly failure: string | null };

export function finalPass(
  detail: Pick<EpisodeDetail, "episode" | "job">,
  analysis: AnalysisStatus | undefined,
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
  // A try after a failure: its delay is the reason, and the failure the why.
  if (job.notBeforeMs !== null) {
    return { kind: "waiting", reason: null, failure: job.failure, retryAtMs: job.notBeforeMs };
  }
  if (analysis === undefined) {
    return { kind: "waiting", reason: null, failure: null, retryAtMs: null };
  }
  const reason = waitReasonText(analysis, episode);
  // The server's pause holds every job, this one too; `retry-later`'s time is in its words.
  const reasons = waitingForOf(analysis, episode);
  const timed = reasons.length > 0 && !reasons.includes("retry-later");
  return {
    kind: "waiting",
    reason,
    failure: null,
    retryAtMs: timed ? analysis.retryAtMs : null,
  };
}
