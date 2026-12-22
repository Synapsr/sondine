import type { ModelsStatus } from "@sondine/api";
import { Button } from "@sondine/ui/components/button";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@sondine/ui/components/collapsible";
import { Progress, ProgressLabel, ProgressValue } from "@sondine/ui/components/progress";
import { CircleCheckIcon, DownloadIcon } from "@sondine/ui/icon";
import { useMutation } from "@tanstack/react-query";
import { errorMessage, orpc } from "../../core/orpc";
import { formatBytes } from "../../lib/bytes";
import { m } from "../../paraglide/messages.js";
import { getLocale } from "../../paraglide/runtime.js";
import { Loading } from "../shell/loading-screen";
import { ModelPanel, problemText, useModels } from "./model-panel";
import { efficientModels, engineDownloadView } from "./model-view";

// The efficient engine as one download (ADR 067; Téo, 2026-12-22): a card
// named after it, its size, one button for every file it lacks, one
// progress, « Pause », and what went wrong. Its files, their real names and
// licenses, and choosing a file wait behind « Détails », closed at first.
// The same in the first run and in Settings.

export function EngineDownload({ title }: { title: string }) {
  const models = useModels();
  if (models.data === undefined) {
    return models.isError ? (
      <p role="alert" className="text-error">
        {errorMessage(models.error)}
      </p>
    ) : (
      <Loading />
    );
  }
  return <EngineCard title={title} status={models.data} />;
}

function EngineCard({ title, status }: { title: string; status: ModelsStatus }) {
  const locale = getLocale();
  const files = efficientModels(status);
  const view = engineDownloadView(status, files, status.dicowOptional);
  const download = useMutation({
    // Every file it lacks at once: core runs one job per file (ADR 016).
    mutationFn: (ids: readonly string[]) =>
      Promise.all(ids.map((artifactId) => orpc.models.download.call({ artifactId }))),
  });
  const pause = useMutation({
    // Their bytes kept, to resume where each stopped.
    mutationFn: (ids: readonly string[]) =>
      Promise.all(ids.map((artifactId) => orpc.models.cancel.call({ artifactId, discard: false }))),
  });
  const error = download.error ?? pause.error;
  const size = formatBytes(view.sizeBytes, locale);
  const left = formatBytes(view.leftBytes, locale);
  return (
    <section aria-label={title} className="flex w-full flex-col gap-s">
      <div className="flex flex-col gap-s corner-m bg-neutral-2 p-m">
        <div className="flex items-baseline justify-between gap-s">
          <p className="font-body font-medium">{title}</p>
          <p className="text-body-xs text-cte-text-muted">{size}</p>
        </div>
        {view.busy ? (
          <Progress value={Math.round((view.doneBytes / Math.max(1, view.sizeBytes)) * 100)}>
            <ProgressLabel>
              {m.model_downloading_bytes({ done: formatBytes(view.doneBytes, locale), size })}
            </ProgressLabel>
            <ProgressValue />
          </Progress>
        ) : null}
        {view.ready ? (
          <p className="flex items-center gap-xs">
            <CircleCheckIcon aria-hidden className="text-success" />
            {view.complete ? m.model_ready() : m.model_engine_ready_partial()}
          </p>
        ) : null}
        {view.busy
          ? null
          : view.problems.map((code) => (
              <p key={code} role="alert" className="text-error">
                {problemText[code]()}
              </p>
            ))}
        {view.resumes && !view.busy ? (
          <p className="text-body-xs text-cte-text-muted">
            {m.model_partial({ done: formatBytes(view.doneBytes, locale), size })}
          </p>
        ) : null}
      </div>
      {view.busy ? (
        <div className="flex flex-wrap items-center gap-xs">
          <Button
            variant="secondary"
            isPending={pause.isPending}
            onClick={() => pause.mutate(view.running)}
          >
            {m.model_pause()}
          </Button>
        </div>
      ) : view.complete ? null : (
        <div className="flex flex-col items-start gap-xs">
          <Button
            disabled={view.missingDiskBytes > 0}
            isPending={download.isPending}
            onClick={() => download.mutate(view.toDownload)}
          >
            <DownloadIcon />
            {view.resumes ? m.model_resume({ size: left }) : m.model_download({ size: left })}
          </Button>
          <p className="text-body-xs text-cte-text-muted">
            {view.missingDiskBytes > 0
              ? m.model_disk_short({
                  needed: formatBytes(status.freeDiskBytes + view.missingDiskBytes, locale),
                  free: formatBytes(status.freeDiskBytes, locale),
                })
              : m.model_download_note({ free: formatBytes(status.freeDiskBytes, locale) })}
          </p>
        </div>
      )}
      <Collapsible>
        <CollapsibleTrigger className="text-body-s text-cte-text-muted">
          {m.model_details()}
        </CollapsibleTrigger>
        <CollapsiblePanel className="pt-xs">
          <ModelPanel filesOnly only={files.map((artifact) => artifact.artifactId)} />
        </CollapsiblePanel>
      </Collapsible>
      {error === null ? null : (
        <p role="alert" className="text-error">
          {errorMessage(error)}
        </p>
      )}
    </section>
  );
}
