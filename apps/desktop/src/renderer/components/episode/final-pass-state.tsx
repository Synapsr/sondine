import type { EpisodeSummary } from "@sondine/api";
import { Button } from "@sondine/ui/components/button";
import {
  Popover,
  PopoverDescription,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "@sondine/ui/components/popover";
import { ClockIcon, WarningIcon } from "@sondine/ui/icon";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { getLocale } from "../../paraglide/runtime.js";
import { orpc } from "../../core/orpc";
import type { FinalPass } from "../../lib/final-pass";
import { m } from "../../paraglide/messages.js";
import { retryTimeText } from "../../../shared/queue-line";
import { failureText } from "./request-state";

// Near-live text once the conversation ended, on the transcript's tab: a clock
// while the final pass waits or runs, a warning once it failed; behind it, on
// hover or click, why, when the next try is, and « Réessayer » after a failure.

/** The state's words: the title, then why and when; `live`: near-live text is shown meanwhile. */
/** `live`: what its near-live text holds; null when it has none. */
export function finalPassWords(
  pass: FinalPass,
  live: "text" | "voices" | null,
): { title: string; text: string } {
  const provisional =
    live === null ? null : live === "voices" ? m.live_why_voices() : m.live_why();
  switch (pass.kind) {
    case "running":
      return {
        title:
          pass.progress === null
            ? m.live_final()
            : `${m.live_final()} · ${new Intl.NumberFormat(getLocale(), { style: "percent" }).format(pass.progress)}`,
        text: provisional ?? "",
      };
    case "failed":
      return {
        title: m.final_failed_title(),
        text: [failureText(pass.failure), live === null ? null : m.final_kept()]
          .filter((part) => part !== null)
          .join(" "),
      };
    case "waiting": {
      // What failed last, then what holds it now, then when it goes again.
      const failed = pass.failure === null ? null : failureText(pass.failure);
      const why = pass.reason === null ? null : m.final_waiting_because({ reason: pass.reason });
      const when =
        pass.retryAtMs === null ? null : m.final_retry_at({ time: retryTimeText(pass.retryAtMs) });
      return {
        title:
          failed === null && why === null && when === null
            ? m.live_final_soon()
            : m.final_waiting_title(),
        text: [provisional, failed, why, when].filter((part) => part !== null).join(" "),
      };
    }
  }
}

export function FinalPassState({
  episode,
  pass,
}: {
  episode: Pick<EpisodeSummary, "id" | "speakerCount">;
  pass: FinalPass;
}) {
  const queryClient = useQueryClient();
  const retry = useMutation(
    orpc.analysis.request.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.episodes.key() }),
    }),
  );
  const { title, text } = finalPassWords(pass, episode.speakerCount > 0 ? "voices" : "text");
  const failed = pass.kind === "failed";
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        closeDelay={150}
        aria-label={title}
        render={
          <span
            role="button"
            tabIndex={0}
            className={`flex items-center corner-full focus-ring ${failed ? "text-error" : "text-cte-text-muted"}`}
          />
        }
      >
        {failed ? <WarningIcon /> : <ClockIcon />}
      </PopoverTrigger>
      <PopoverPopup side="bottom" className="gap-s">
        <PopoverTitle>{title}</PopoverTitle>
        <PopoverDescription>{text}</PopoverDescription>
        {failed && pass.failure !== "audio_unavailable" ? (
          <Button
            variant="secondary"
            isPending={retry.isPending}
            onClick={() => retry.mutate({ episodeId: episode.id })}
          >
            {m.request_retry()}
          </Button>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}
