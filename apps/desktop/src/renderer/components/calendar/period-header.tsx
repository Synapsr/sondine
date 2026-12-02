import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { ChevronLeftIcon, ChevronRightIcon, EllipsisIcon } from "@sondine/ui/icon";
import { useEffect, useRef, type ReactNode } from "react";
import { Kbd } from "@sondine/ui/components/kbd";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import { typingIn } from "../episode/context-strip";
import { m } from "../../paraglide/messages.js";
import { titleClassName } from "../shell/screen";
import type { PeriodHeading } from "./period-heading";

// The header of a day, a week or a month (Today and the calendar), one shape
// for all (Téo, 2026-11-20: going to another day moved the title, the
// controls and the column beside the thread). A title and a line under it.
// The arrows frame that line, the period between them (Téo, 2026-12-02: at
// the far end they were taken for the window's own back and forward), as
// small as the line itself. Level with the
// title: « Aujourd'hui », the zoom and the « ⋯ », each holding its slot
// while hidden, so nothing moves from one period to the next.

export function PeriodHeader({
  heading,
  zoom,
  atToday,
  onToday,
  previous,
  next,
  menu,
}: {
  heading: PeriodHeading;
  zoom: ReactNode;
  atToday: boolean;
  onToday: () => void;
  previous: { label: string; onClick: () => void };
  next: { label: string; onClick: () => void; disabled: boolean };
  /** Day only: the « ⋯ ». */
  menu?: ReactNode;
}) {
  // ← and → go to the period before and after, as the arrows and a swipe do
  // (Téo, 2026-12-02), unless a field, a menu or a window has the keys.
  const keys = useRef({ previous, next });
  keys.current = { previous, next };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (event.defaultPrevented || typingIn(event.target) || popupOpen()) return;
      const { previous: before, next: after } = keys.current;
      if (event.key === "ArrowLeft") before.onClick();
      else if (!after.disabled) after.onClick();
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <header data-slot="period-header" className="flex flex-col gap-xs">
      <div className="flex items-start gap-s">
        <h1 data-slot="period-title" className={cn(titleClassName, "min-w-0 flex-1 truncate")}>
          {heading.title}
        </h1>
        {/* The buttons' own inset hangs outside, so their icons line up with the edge. */}
        <div data-slot="period-controls" className="-me-s flex shrink-0 items-center gap-xxs">
          <Button
            variant="ghost"
            className={atToday ? "invisible" : undefined}
            aria-hidden={atToday}
            tabIndex={atToday ? -1 : undefined}
            onClick={onToday}
          >
            {m.day_today()}
          </Button>
          {zoom}
          {menu ?? (
            // The « ⋯ »'s place, held, so the zoom stays put from a day to its week.
            <Button variant="ghost" size="icon" className="invisible" aria-hidden tabIndex={-1}>
              <EllipsisIcon />
            </Button>
          )}
        </div>
      </div>
      {/* The period between its arrows, as small as its line (Téo, 2026-12-02). */}
      <div className="-ms-xxs flex min-w-0 items-center gap-xxs">
        <PeriodArrow label={previous.label} keyName="←" onClick={previous.onClick}>
          <ChevronLeftIcon />
        </PeriodArrow>
        <p data-slot="period-subtitle" className="min-w-0 truncate text-cte-text-muted">
          {heading.subtitle}
        </p>
        <PeriodArrow label={next.label} keyName="→" disabled={next.disabled} onClick={next.onClick}>
          <ChevronRightIcon />
        </PeriodArrow>
      </div>
    </header>
  );
}

/** A menu, a popover or a dialog is open: the arrow keys are its own. */
function popupOpen(): boolean {
  return (
    document.querySelector(
      '[role="menu"], [role="dialog"], [role="listbox"], [data-popup-open]',
    ) !== null
  );
}

/** One of the period's arrows; under the pointer, its name, its key, and the swipe. */
function PeriodArrow({
  label,
  keyName,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  keyName: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-s"
            aria-label={label}
            aria-keyshortcuts={keyName === "←" ? "ArrowLeft" : "ArrowRight"}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>
        <span className="flex flex-col gap-xxs">
          <span className="flex items-center gap-xs">
            {label} <Kbd>{keyName}</Kbd>
          </span>
          <span className="opacity-70">{m.period_swipe()}</span>
        </span>
      </TooltipPopup>
    </Tooltip>
  );
}
