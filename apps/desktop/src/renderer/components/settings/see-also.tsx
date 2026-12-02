import { cn } from "@sondine/ui";
import { LinkIcon } from "@sondine/ui/icon";
import { Link } from "@tanstack/react-router";
import { m } from "../../paraglide/messages.js";
import { relatedOf } from "./settings-index";

// A setting's related settings (Téo, 2026-12-02): a small grey chip for each,
// at the right of its title's line, which opens the other setting and lights
// it, as a search does. What leads where is in settings-index.ts.

export function SeeAlso({ of, className }: { of: string | undefined; className?: string }) {
  const related = of === undefined ? [] : relatedOf(of);
  if (related.length === 0) return null;
  return (
    <nav aria-label={m.settings_related()} className={cn("flex flex-wrap gap-xs", className)}>
      {related.map((entry) => (
        <Link
          key={entry.id}
          to="/settings/$page"
          params={{ page: entry.page }}
          search={{ setting: entry.id }}
          className="inline-flex items-center gap-xxs corner-xs bg-neutral-2 px-xs py-xxs text-body-xs text-cte-text-muted control-hover:bg-neutral-3 control-hover:text-cte-text focus-ring"
        >
          <LinkIcon aria-hidden className="size-[0.875rem] shrink-0" />
          {entry.label()}
        </Link>
      ))}
    </nav>
  );
}
