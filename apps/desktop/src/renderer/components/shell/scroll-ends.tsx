import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import { ArrowUpIcon } from "@sondine/ui/icon";
import { useEffect, useState } from "react";
import { scrollBehavior } from "../../lib/scroll-behavior";
import { m } from "../../paraglide/messages.js";
import { endsShown } from "./scroll-ends-view";

// To the top and to the bottom of a long screen in one click (Téo,
// 2026-12-23: « des fois je veux juste revenir tout en haut et je suis
// obligé de scroller, scroller »). A column of its own beside the content,
// as wide as an icon button, so neither button ever lies over the text, in a
// narrow window too; each holds to its edge of the view while the page
// scrolls, the way down just above the player. Each shows only while it
// helps (scroll-ends-view.ts), at once, without motion (ADR 037's catalogue
// has none for it); a hidden one keeps its room and leaves the tab order.

/** The scroll container of every screen (app-shell). */
const scroller = () => document.getElementById("main");

export type ScrollEnd = "top" | "bottom";

export function ScrollEnds({
  live = false,
  onJump,
}: {
  /** Live text follows what is said: the way down is « Revenir au direct ». */
  live?: boolean;
  /**
   * Called before the page moves; `keyboard` when the button was used from
   * the keyboard, whose focus then goes to that end's content.
   */
  onJump?: (end: ScrollEnd, keyboard: boolean) => void;
}) {
  const [shown, setShown] = useState({ up: false, down: false });
  useEffect(() => {
    const container = scroller();
    if (container === null) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const next = endsShown(
        {
          top: container.scrollTop,
          height: container.scrollHeight,
          view: container.clientHeight,
        },
        live,
      );
      setShown((current) =>
        current.up === next.up && current.down === next.down ? current : next,
      );
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };
    measure();
    container.addEventListener("scroll", schedule, { passive: true });
    // The page grows (live text, a transcript loading) or the window changes.
    const resized = new ResizeObserver(schedule);
    resized.observe(container);
    for (const child of container.children) resized.observe(child);
    return () => {
      container.removeEventListener("scroll", schedule);
      resized.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [live]);

  const jump = (end: ScrollEnd, button: HTMLElement) => {
    const container = scroller();
    if (container === null) return;
    // The button hides at its end: a keyboard's focus must not fall to the page.
    onJump?.(end, button.matches(":focus-visible"));
    container.scrollTo({
      top: end === "top" ? 0 : container.scrollHeight,
      behavior: scrollBehavior(),
    });
  };
  return (
    <div
      data-slot="scroll-ends"
      className="pointer-events-none flex flex-col justify-between gap-s"
    >
      <End
        shown={shown.up}
        label={m.scroll_top()}
        className="top-xs"
        onClick={(button) => jump("top", button)}
      />
      <End
        shown={shown.down}
        label={live ? m.live_back() : m.scroll_bottom()}
        down
        className="bottom-xs"
        onClick={(button) => jump("bottom", button)}
      />
    </div>
  );
}

function End({
  shown,
  label,
  down = false,
  className,
  onClick,
}: {
  shown: boolean;
  label: string;
  down?: boolean;
  className: string;
  onClick: (button: HTMLElement) => void;
}) {
  return (
    <div className={cn("sticky", className, !shown && "invisible")}>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="secondary"
              size="icon"
              aria-label={label}
              className="pointer-events-auto shadow-m"
              onClick={(event) => onClick(event.currentTarget)}
            />
          }
        >
          <ArrowUpIcon className={down ? "rotate-180" : undefined} />
        </TooltipTrigger>
        <TooltipPopup side="left">{label}</TooltipPopup>
      </Tooltip>
    </div>
  );
}
