import { ArrowRightIcon } from "@sondine/ui/icon";
import { Link } from "@tanstack/react-router";
import { m } from "../../paraglide/messages.js";
import { relatedOf } from "./settings-index";

// A setting's related settings (Téo, 2026-12-02): a quiet link under its
// row to each, which opens the other setting and lights it, as a search
// does. What leads where is in settings-index.ts.

export function SeeAlso({ of }: { of: string | undefined }) {
  const related = of === undefined ? [] : relatedOf(of);
  if (related.length === 0) return null;
  return (
    <nav aria-label={m.settings_related()} className="flex flex-wrap gap-x-m gap-y-xxs">
      {related.map((entry) => (
        <Link
          key={entry.id}
          to="/settings/$page"
          params={{ page: entry.page }}
          search={{ setting: entry.id }}
          className="inline-flex items-center gap-xxs corner-xs text-body-s text-cte-text-muted underline-offset-2 hover:text-cte-text hover:underline focus-ring"
        >
          <ArrowRightIcon aria-hidden className="shrink-0" />
          {entry.label()}
        </Link>
      ))}
    </nav>
  );
}
