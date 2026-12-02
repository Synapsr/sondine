import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { ChevronDownIcon } from "@sondine/ui/icon";
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { m } from "../../paraglide/messages.js";

// A consent in two layers (ADR 057; Téo, 2026-12-01): two or three short
// lines with what matters (what leaves, to whom, who could see it, what it
// costs), then the whole text as before, unchanged, behind « Détails »: a
// small button lined up with the lines above, its chevron turning when open.
// What is sent does not change; every line stays true (docs/network.md).

export function ConsentPoints({
  points,
  details,
  className,
  ...props
}: Omit<ComponentProps<"div">, "children"> & {
  points: readonly string[];
  /** The full text, as it was: one or more paragraphs; left out where a « Détails » button of the page's shows it. */
  details?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  // A dialog's description renders it, its id included, so the dialog names it.
  return (
    <div data-slot="consent-points" {...props} className={cn("flex flex-col gap-xs", className)}>
      {points.length === 1 ? (
        <p>{points[0]}</p>
      ) : (
        <ul className="flex flex-col gap-xxs">
          {points.map((point) => (
            <li key={point} className="flex gap-xs">
              <span aria-hidden className="text-cte-text-muted">
                ·
              </span>
              <span>{point}</span>
            </li>
          ))}
        </ul>
      )}
      {details === undefined ? null : (
        <>
          <Button
            variant="ghost"
            className="-ms-xs self-start text-cte-text-muted"
            aria-expanded={open}
            aria-controls={panel}
            onClick={() => setOpen((value) => !value)}
          >
            {m.consent_details()}
            <ChevronDownIcon
              className={cn(
                "transition-transform duration-motion ease-motion motion-reduce:transition-none",
                open && "rotate-180",
              )}
            />
          </Button>
          {open ? (
            <div id={panel} className="flex flex-col gap-xs text-body-s text-cte-text-muted">
              {details}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
