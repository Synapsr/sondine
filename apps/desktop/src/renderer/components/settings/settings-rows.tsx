import { cn } from "@sondine/ui";
import { useId, type ReactNode } from "react";

// A settings page's parts (Téo, 2026-11-29: less text, the patterns of the
// Mac's own settings): rows grouped in cards, as the Settings list itself.
// A row says what it is in a few words, one muted line at most, and holds
// its control at its end; what explains more stays out.

/** A card of rows, with a quiet title above it when the page has several. */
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
        <h2 id={id} className="px-s font-body font-medium text-body-s text-cte-text-muted">
          {title}
        </h2>
      )}
      <ul className="flex flex-col corner-m bg-cte-canvas p-xxs ring-[1px] ring-neutral-4">
        {children}
      </ul>
      {footer === undefined ? null : (
        <div className="px-s text-body-xs text-cte-text-muted">{footer}</div>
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
    <li className={cn("flex flex-col gap-s corner-s p-s", className)}>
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
