import type { ModelsStatus } from "@sondine/api";
import { Button } from "@sondine/ui/components/button";
import { FolderIcon } from "@sondine/ui/icon";
import { useMutation } from "@tanstack/react-query";
import { errorMessage, orpc } from "../../core/orpc";
import { formatBytes } from "../../lib/bytes";
import { m } from "../../paraglide/messages.js";
import { getLocale } from "../../paraglide/runtime.js";
import { engineParts, type EnginePartRole } from "./model-view";

// Behind the efficient engine's « Détails » (ADR 067; Téo, 2026-12-22: « why
// four things? »): one line per part, what it does first and its model's name
// small under it, its state on the same line, its license a quiet link at the
// end. A file chosen by hand, or found on this Mac, is offered once, for the
// list.

const roleText: Record<EnginePartRole, () => string> = {
  writes: () => m.model_part_writes(),
  voices: () => m.model_part_voices(),
  readable: () => m.model_part_readable(),
};

export function EngineParts({ status }: { status: ModelsStatus }) {
  const locale = getLocale();
  const parts = engineParts(status);
  const missing = parts.flatMap((part) => part.artifacts).filter((a) => a.phase !== "ready");
  const found = missing.filter((artifact) => artifact.found !== null);
  const add = useMutation(orpc.models.addFile.mutationOptions());
  const importFound = useMutation({
    mutationFn: () =>
      Promise.all(found.map(({ artifactId }) => orpc.models.import.call({ artifactId }))),
  });
  const percent = new Intl.NumberFormat(locale, { style: "percent" });
  const outcome = add.data?.outcome;
  const error = add.error ?? importFound.error;
  return (
    <div className="flex flex-col gap-s">
      <ul className="flex flex-col">
        {parts.map((part) => (
          <li
            key={part.role}
            className="grid grid-cols-[1fr_auto] items-baseline gap-x-s border-t border-neutral-3 py-xs first:border-t-0"
          >
            <span className="text-body-s font-medium">{roleText[part.role]()}</span>
            <span className="text-end text-body-xs text-cte-text-muted tabular-nums">
              {part.ready
                ? m.settings_model_ready()
                : percent.format(Math.floor(part.done * 100) / 100)}
            </span>
            <span className="text-body-xs text-cte-text-muted">
              {`${part.name} · ${formatBytes(part.sizeBytes, locale)}`}
            </span>
            {/* Main opens this pinned page in the default browser, never in Sondine. */}
            <a
              href={part.license.url}
              target="_blank"
              rel="noreferrer"
              className="corner-xs text-end text-body-xs text-cte-text-muted underline underline-offset-2 focus-ring"
            >
              {m.settings_dictate_model_license({ name: part.license.name })}
            </a>
          </li>
        ))}
      </ul>
      {missing.length === 0 ? null : (
        <div className="flex flex-wrap items-center gap-xs">
          {found.length === 0 ? null : (
            <Button
              variant="secondary"
              isPending={importFound.isPending}
              onClick={() => importFound.mutate()}
            >
              {m.model_import_found()}
            </Button>
          )}
          <Button
            variant="ghost"
            className="-ms-xs"
            isPending={add.isPending}
            onClick={() => add.mutate({ artifactIds: missing.map((a) => a.artifactId) })}
          >
            <FolderIcon />
            {m.model_pick()}
          </Button>
        </div>
      )}
      {outcome === "busy" ? (
        <p className="text-body-xs text-cte-text-muted">{m.model_pick_busy()}</p>
      ) : null}
      {error !== null || outcome === "unknown-file" ? (
        <p role="alert" className="text-body-s text-error">
          {error === null ? m.settings_dictate_model_unknown_file() : errorMessage(error)}
        </p>
      ) : null}
    </div>
  );
}
