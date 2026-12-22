import type { ComputeStatus, ModelsStatus } from "@sondine/api";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@sondine/ui/components/alert-dialog";
import { Button } from "@sondine/ui/components/button";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@sondine/ui/components/collapsible";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { formatBytes } from "../../lib/bytes";
import { m } from "../../paraglide/messages.js";
import { getLocale } from "../../paraglide/runtime.js";
import { useModels } from "./model-panel";
import { unusedNemotron } from "./model-view";

// The multilingual engine's model, still on this Mac while another engine
// transcribes (ADR 067): what it takes, and behind « Détails », « Effacer »,
// asked first, saying it can be downloaded again. The diarizer, a dictation's
// models and the journal's are never offered here.

export function UnusedEngine({ compute }: { compute: ComputeStatus }) {
  const models = useModels();
  const status = models.data;
  if (status === undefined) return null;
  const model = unusedNemotron(status, compute);
  return model === null ? null : <UnusedCard status={status} artifactId={model.artifactId} />;
}

function UnusedCard({ status, artifactId }: { status: ModelsStatus; artifactId: string }) {
  const locale = getLocale();
  const [open, setOpen] = useState(false);
  const erase = useMutation({
    ...orpc.models.erase.mutationOptions(),
    onSuccess: () => setOpen(false),
  });
  const model = status.artifacts.find((artifact) => artifact.artifactId === artifactId);
  if (model === undefined) return null;
  const size = formatBytes(model.sizeBytes, locale);
  return (
    <section
      aria-label={m.compute_device_nemotron()}
      className="flex max-w-[40rem] flex-col gap-xs corner-m bg-neutral-2 p-m"
    >
      <p className="font-medium">{m.compute_device_nemotron()}</p>
      <p className="text-body-s text-cte-text-muted">{m.model_unused_kept({ size })}</p>
      <Collapsible>
        <CollapsibleTrigger className="text-body-s text-cte-text-muted">
          {m.model_details()}
        </CollapsibleTrigger>
        <CollapsiblePanel className="flex flex-col items-start gap-xs pt-xs">
          <p className="text-body-xs text-cte-text-muted">{model.displayName}</p>
          <AlertDialog open={open} onOpenChange={setOpen}>
            <AlertDialogTrigger variant="secondary">{m.model_erase({ size })}</AlertDialogTrigger>
            <AlertDialogPopup>
              <AlertDialogTitle>{m.model_erase_title()}</AlertDialogTitle>
              <AlertDialogDescription>{m.model_erase_detail({ size })}</AlertDialogDescription>
              {erase.error === null ? null : (
                <p role="alert" className="text-body-s text-error">
                  {errorMessage(erase.error)}
                </p>
              )}
              <AlertDialogFooter>
                <AlertDialogClose>{m.cancel()}</AlertDialogClose>
                <Button
                  variant="danger"
                  isPending={erase.isPending}
                  onClick={() => erase.mutate({ artifactId })}
                >
                  {m.model_erase_confirm()}
                </Button>
              </AlertDialogFooter>
            </AlertDialogPopup>
          </AlertDialog>
        </CollapsiblePanel>
      </Collapsible>
    </section>
  );
}
