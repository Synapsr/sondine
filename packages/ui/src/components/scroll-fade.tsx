import { type ComponentProps, useLayoutEffect, useRef, useState } from "react";
import { cn } from "../lib/cn";

// A list that scrolls on its own, its edges fading where more lies beyond
// (Téo, 2026-12-02): a soft end instead of a hard cut, only on the side that
// can still scroll, so a list that fits shows no fade at all. A mask, not a
// layer of color, so it works on any surface, light or dark.

export type ScrollFadeProps = ComponentProps<"div">;

/** How far the fade reaches into the list, on the side that can scroll. */
const fadeClassName = [
  "[--fade-start:0px] [--fade-end:0px]",
  "data-fade-start:[--fade-start:var(--space-l)] data-fade-end:[--fade-end:var(--space-l)]",
  "[mask-image:linear-gradient(to_bottom,transparent,black_var(--fade-start),black_calc(100%-var(--fade-end)),transparent)]",
].join(" ");

export function ScrollFade({ className, children, onScroll, ...props }: ScrollFadeProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  const measure = () => {
    const element = ref.current;
    if (element === null) return;
    const start = element.scrollTop > 1;
    const end = element.scrollTop + element.clientHeight < element.scrollHeight - 1;
    setEdges((previous) =>
      previous.start === start && previous.end === end ? previous : { start, end },
    );
  };
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    measure();
    // The list or what it holds changes size: what can still scroll changes too.
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      data-slot="scroll-fade"
      data-fade-start={edges.start ? "" : undefined}
      data-fade-end={edges.end ? "" : undefined}
      onScroll={(event) => {
        measure();
        onScroll?.(event);
      }}
      className={cn("min-h-0 overflow-y-auto overscroll-contain", fadeClassName, className)}
      {...props}
    >
      {children}
    </div>
  );
}
