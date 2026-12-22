import { Button } from "@sondine/ui/components/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import {
  Popover,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "@sondine/ui/components/popover";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { orpc } from "../../core/orpc";
import { useLocale } from "../../i18n/locale";
import { formatBytes } from "../../lib/bytes";
import { m } from "../../paraglide/messages.js";
import { queueLine, queueLineText } from "../../../shared/queue-line";
import {
  downloadLeft,
  efficientModels,
  engineModelsMissing,
  lightModels,
  modelsTooBig,
} from "../models/model-view";
import { useModels } from "../models/model-panel";
import { AnalysisChecks } from "../status/analysis-checks";

// While this Mac transcribes (Téo, 2026-12-02): in the sidebar, how many
// recordings wait and why they have not started; a click shows each condition
// the next one waits for, with the switches that stop waiting for it, as
// Settings ▸ Avancé does. It teaches how transcription runs on this Mac alone.
// Without a model, the button that installs it instead, or, on a Mac too small
// for it, why and where else. With DiCoW chosen and its models missing, the
// notice that offers them, and their size (ADR 067); the user starts the
// download. Nothing when nothing waits, or when another machine transcribes.

export function SidebarQueueCard() {
  const compute = useQuery(orpc.compute.get.queryOptions());
  const models = useModels();
  const status = useQuery(orpc.status.watch.experimental_liveOptions({ retry: true }));
  const { locale } = useLocale();
  const analysis = status.data?.analysis;
  if (compute.data?.destination !== "device" || analysis === undefined) return null;
  const line = queueLine(analysis);
  if (line.kind === "empty") return null;
  const running = line.kind === "running";
  // No model: no list of conditions, the one thing to do (Téo, 2026-12-02); on a Mac
  // too small for it, why, and the other places to transcribe.
  // Only when the model is missing indeed: installed, it is the conditions that tell.
  const mode = compute.data.deviceMode;
  const own =
    models.data === undefined || mode === "nemotron"
      ? undefined
      : mode === "dicow"
        ? efficientModels(models.data)
        : lightModels(models.data);
  const modelMissing = models.data !== undefined && engineModelsMissing(models.data, mode);
  if (line.kind === "waiting" && line.reason === "no-model" && modelMissing) {
    // DiCoW fits every Mac: only Nemotron can be too big (ADR 067).
    const tooBig = mode === "nemotron" && models.data !== undefined && modelsTooBig(models.data);
    const efficient = mode === "dicow" && models.data !== undefined;
    return (
      <section aria-label={m.analysis_heading()} className="mb-s flex flex-col gap-xs px-xs">
        <p className="text-body-s">
          <span className="font-medium">{m.queue_waiting({ count: String(line.waiting) })}</span>
          <span className="text-cte-text-muted">
            {" · "}
            {efficient ? m.queue_sidebar_efficient_missing() : m.queue_sidebar_no_model()}
          </span>
        </p>
        {efficient && models.data !== undefined ? (
          <p className="text-body-xs text-cte-text-muted">
            {m.compute_device_download({
              size: formatBytes(downloadLeft(models.data, own), locale),
            })}
          </p>
        ) : null}
        {tooBig ? (
          <p className="text-body-xs text-cte-text-muted">{m.queue_sidebar_too_small()}</p>
        ) : null}
        <Button
          variant="secondary"
          className="w-full"
          nativeButton={false}
          render={
            <Link
              to="/settings/$page"
              params={{ page: "transcription" }}
              search={{ setting: tooBig ? "where" : "model" }}
            />
          }
        >
          {tooBig ? m.queue_sidebar_elsewhere() : m.queue_sidebar_install()}
        </Button>
      </section>
    );
  }
  return (
    <Popover>
      {/* As a row of the sidebar: its mark in the icons' column, a few words; « Pourquoi ? »
          at its end says a click tells why (Téo, 2026-12-02). */}
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <button
                  type="button"
                  className="group/queue flex items-center gap-xs corner-s px-s py-xs text-start font-body font-medium text-body-s text-cte-text-muted control-hover:bg-neutral-3 focus-ring"
                />
              }
            />
          }
        >
          <span aria-hidden className="flex size-[1em] shrink-0 items-center justify-center">
            <span
              className={
                running
                  ? "live-dot size-xs corner-full bg-success"
                  : "size-xs corner-full bg-neutral-6"
              }
            />
          </span>
          <span className="min-w-0 flex-1 truncate">
            {running ? m.queue_running() : m.queue_waiting({ count: String(line.waiting) })}
          </span>
          {running ? null : (
            <span className="shrink-0 font-regular text-body-xs underline decoration-dotted underline-offset-2 group-hover/queue:text-cte-text">
              {m.queue_sidebar_why()}
            </span>
          )}
        </TooltipTrigger>
        <TooltipPopup side="right">{queueLineText(line)}</TooltipPopup>
      </Tooltip>
      <PopoverPopup side="right" align="end" className="w-[22rem] gap-s p-s">
        <div className="flex flex-col gap-xxs">
          <PopoverTitle>{m.analysis_heading()}</PopoverTitle>
          {/* The whole line, with its reason, here rather than in the sidebar. */}
          <p className="text-body-s text-cte-text-muted">{queueLineText(line)}</p>
        </div>
        <AnalysisChecks analysis={analysis} />
      </PopoverPopup>
    </Popover>
  );
}
