import { cn } from "@sondine/ui";
import { useId, type ReactNode } from "react";
import { rowDivider } from "../today/today-rows";

// A settings page's parts (Téo, 2026-11-29: less text, the patterns of the
// Mac's own settings, and no cards): rows on the page itself, a thin line
// between them. A row says what it is in a few words, one muted line at
// most, and holds its control at its end; what explains more stays out.

/** Rows that go together, with a quiet title above them when the page has several. */
export function SettingsGroup({
  title,
  footer,
  children,
}: {
  title?: string;
  /** One muted line under the card, for what concerns all its rows. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={title === undefined ? undefined : id}
      className="flex flex-col gap-xs"
    >
      {title === undefined ? null : (
        <h2 id={id} className="font-body font-medium text-body-s text-cte-text-muted">
          {title}
        </h2>
      )}
      <ul className="flex flex-col">{children}</ul>
      {footer === undefined ? null : (
        <div className="text-body-xs text-cte-text-muted">{footer}</div>
      )}
    </section>
  );
}

/** One setting: its name, a muted line, and its control at the end. */
export function SettingsRow({
  label,
  description,
  control,
  children,
  className,
}: {
  label: ReactNode;
  description?: ReactNode;
  /** The switch, the choice or the button, at the row's end. */
  control?: ReactNode;
  /** What shows under the row, inside the card (a list, a field). */
  children?: ReactNode;
  className?: string;
}) {
  return (
    <li className={cn("flex flex-col gap-s py-s", rowDivider, className)}>
      <div className="flex flex-wrap items-center gap-x-m gap-y-xs">
        <div className="flex min-w-[12rem] flex-1 flex-col">
          <span className="font-medium">{label}</span>
          {description === undefined || description === null ? null : (
            <span className="text-body-s text-cte-text-muted">{description}</span>
          )}
        </div>
        {control === undefined ? null : <div className="flex shrink-0 items-center">{control}</div>}
      </div>
      {children}
    </li>
  );
}
