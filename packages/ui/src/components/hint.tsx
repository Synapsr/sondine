import { useReducedMotion } from "motion/react";
import { type ReactElement, type ReactNode, useEffect, useState } from "react";
import { InfoIcon } from "../icon";
import { cn } from "../lib/cn";
import { useSeen } from "../lib/seen";
import { Button } from "./button";
import { Popover, PopoverDescription, PopoverPopup, PopoverTitle, PopoverTrigger } from "./popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./tooltip";

// Help behind a click (ADR 057): the action says what it does; what takes
// more than its label waits here. Under the pointer, one line; on a click, a
// small window with a demo made of the app's own parts on invented data (the
// site's feature cards), the line, and « Got it ». Once got, the help is
// gone for good (seen.ts). No words of its own: the app passes them in.

export interface HintProps {
  /** Names this help in what was seen: one per idea, stable across versions. */
  id: string;
  /** The small « i »'s accessible name, or a custom trigger's words (« How it works »). */
  label: string;
  /** The one line shown under the pointer and in the window. */
  line: string;
  /** The window's title. */
  title: string;
  /** The window's demo: a HintDemo. */
  demo?: ReactNode;
  /** The button that says it is understood (« Got it »). */
  done: string;
  /** Another trigger than the small « i »: a chip, a link, the action itself. */
  trigger?: ReactElement;
  /** Shown once the help is understood, in place of the trigger. */
  children?: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
}

export function Hint({
  id,
  label,
  line,
  title,
  demo,
  done,
  trigger,
  children = null,
  side = "bottom",
  align = "start",
}: HintProps) {
  const [seen, markSeen] = useSeen(id);
  const [open, setOpen] = useState(false);
  if (seen && !open) return <>{children}</>;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              data-slot="hint-trigger"
              aria-label={trigger === undefined ? label : undefined}
              render={
                trigger ?? <Button variant="ghost" size="icon-s" className="text-cte-text-muted" />
              }
            />
          }
        >
          {trigger === undefined ? <InfoIcon /> : label}
        </TooltipTrigger>
        {open ? null : <TooltipPopup>{line}</TooltipPopup>}
      </Tooltip>
      <PopoverPopup
        data-slot="hint-popup"
        side={side}
        align={align}
        className="w-[18rem] gap-s p-s"
      >
        {demo}
        <div className="flex flex-col gap-xxs px-xxs">
          <PopoverTitle>{title}</PopoverTitle>
          <PopoverDescription>{line}</PopoverDescription>
        </div>
        <Button
          className="w-full"
          onClick={() => {
            markSeen();
            setOpen(false);
          }}
        >
          {done}
        </Button>
      </PopoverPopup>
    </Popover>
  );
}

export interface HintDemoProps {
  /** Its parts, each a HintDemoStep; they come in again every `loopMs`. */
  children: ReactNode;
  /** How long a round lasts before it starts again. */
  loopMs?: number;
  className?: string;
}

/**
 * A demo's stage: a quiet surface where the app's own parts, at their real
 * size, come in one after the other and start again while the window is open
 * and in front. Still under reduced motion.
 */
export function HintDemo({ children, loopMs = 5200, className }: HintDemoProps) {
  const reduceMotion = useReducedMotion() === true;
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (reduceMotion) return;
    const timer = window.setInterval(() => {
      if (!document.documentElement.hasAttribute("data-still")) setRound((r) => r + 1);
    }, loopMs);
    return () => window.clearInterval(timer);
  }, [loopMs, reduceMotion]);
  return (
    <div
      data-slot="hint-demo"
      aria-hidden="true"
      className={cn(
        "relative flex min-h-[7.5rem] flex-col justify-center gap-xs overflow-hidden corner-s bg-neutral-2 p-m text-body-s",
        className,
      )}
    >
      <div key={round} className="contents">
        {children}
      </div>
    </div>
  );
}

export interface HintDemoStepProps {
  /** When it comes in, from the round's start. */
  at?: number;
  children: ReactNode;
  className?: string;
}

/** One part of a demo, coming in at `at` out of a slight blur. */
export function HintDemoStep({ at = 0, children, className }: HintDemoStepProps) {
  return (
    <div
      data-slot="hint-demo-step"
      className={cn("demo-in", className)}
      style={{ animationDelay: `${at}ms` }}
    >
      {children}
    </div>
  );
}
