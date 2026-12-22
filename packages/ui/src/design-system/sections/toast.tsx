import { useEffect } from "react";
import { Button } from "../../components/button";
import { ToastRegion, type ToastOptions, useToastManager } from "../../components/toast";
import { cn } from "../../lib/cn";
import { Section, Specimen } from "../section";

const CLOSE_LABEL = "Fermer";

function Triggers() {
  const toasts = useToastManager();
  return (
    <>
      <Button
        variant="outline"
        onClick={() =>
          toasts.add({
            title: "Conversation enregistrée",
            description: "Point hebdo produit · Zoom · 42 min",
          })
        }
      >
        Terminer l’enregistrement
      </Button>
      <Button
        variant="outline"
        onClick={() =>
          toasts.add({
            title: "Retiré des engagements",
            actionProps: { children: "Annuler" },
          })
        }
      >
        Retirer un engagement
      </Button>
      <Button
        variant="outline"
        onClick={() =>
          toasts.add({
            id: "paused",
            title: "Écoute en pause",
            description: "Reprise automatique dans 15 minutes.",
            actionProps: { children: "Reprendre" },
          })
        }
      >
        Mettre en pause l’écoute
      </Button>
    </>
  );
}

// Each static stage has its own region, whose toasts never time out.
// `contain-layout` holds the region's fixed position inside the stage.
const STAGES = {
  single: [{ title: "Retiré des engagements", actionProps: { children: "Annuler" } }],
  stack: [
    { title: "Conversation enregistrée", description: "Point hebdo produit · Zoom · 42 min" },
    {
      title: "Conversation supprimée",
      description: "Entretien avec Camille · 18 min",
      actionProps: { children: "Annuler" },
    },
    { title: "Retiré des engagements", actionProps: { children: "Annuler" } },
  ],
} satisfies Record<string, ToastOptions[]>;

function Stage({ id, height, expand = false }: { id: string; height: string; expand?: boolean }) {
  return (
    <div className={cn("relative w-[26rem] contain-layout", height)}>
      <ToastRegion
        id={id}
        expand={expand}
        offset="var(--space-s)"
        closeLabel={CLOSE_LABEL}
        regionLabel="Exemples de notifications"
      />
    </div>
  );
}

export default function ToastSection() {
  const toasts = useToastManager();
  useEffect(() => {
    const show = (toasterId: string, stage: readonly ToastOptions[]) =>
      stage.forEach((toast, index) =>
        toasts.add({ ...toast, id: `${toasterId}-${index}`, toasterId, timeout: 0 }),
      );
    show("example-single", STAGES.single);
    show("example-stack", STAGES.stack);
    show("example-expanded", STAGES.stack);
  }, [toasts]);

  return (
    <Section id="toast" title="Toast">
      <Specimen label="Live (bottom right)">
        <Triggers />
      </Specimen>
      <Specimen label="Single">
        <Stage id="example-single" height="h-[5rem]" />
      </Specimen>
      <Specimen label="Stacked">
        <Stage id="example-stack" height="h-[7rem]" />
      </Specimen>
      <Specimen label="Expanded">
        <Stage id="example-expanded" height="h-[16rem]" expand />
      </Specimen>
    </Section>
  );
}
