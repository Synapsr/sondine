import {
  Popover,
  PopoverPopup,
  PopoverTitle,
  PopoverTrigger,
} from "@sondine/ui/components/popover";
import { ChevronRightIcon } from "@sondine/ui/icon";
import { useQuery } from "@tanstack/react-query";
import { orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { queueLine, queueLineText } from "../../../shared/queue-line";
import { AnalysisChecks } from "../status/analysis-checks";

// While this Mac transcribes (Téo, 2026-12-02): in the sidebar, how many
// recordings wait and why they have not started; a click shows each condition
// the next one waits for, with the switches that stop waiting for it, as
// Settings ▸ Avancé does. It teaches how transcription runs on this Mac alone.
// Nothing when nothing waits, or when another machine transcribes.

export function SidebarQueueCard() {
  const compute = useQuery(orpc.compute.get.queryOptions());
  const status = useQuery(orpc.status.watch.experimental_liveOptions({ retry: true }));
  const analysis = status.data?.analysis;
  if (compute.data?.destination !== "device" || analysis === undefined) return null;
  const line = queueLine(analysis);
  if (line.kind === "empty") return null;
  const running = line.kind === "running";
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="mb-s flex items-center gap-xs corner-s px-xs py-xxs text-start text-body-s control-hover:bg-neutral-3 focus-ring"
          />
        }
      >
        <span
          aria-hidden
          className={
            running
              ? "live-dot size-xs shrink-0 corner-full bg-success"
              : "size-xs shrink-0 corner-full bg-neutral-6"
          }
        />
        <span className="min-w-0 flex-1 text-cte-text-muted">{queueLineText(line)}</span>
        <ChevronRightIcon aria-hidden className="shrink-0 text-cte-text-muted" />
      </PopoverTrigger>
      <PopoverPopup side="right" align="end" className="w-[22rem] gap-s p-s">
        <PopoverTitle>{m.analysis_heading()}</PopoverTitle>
        <AnalysisChecks analysis={analysis} />
      </PopoverPopup>
    </Popover>
  );
}
