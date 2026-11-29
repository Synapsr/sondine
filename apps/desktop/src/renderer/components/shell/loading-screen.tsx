import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { LoaderIcon, SondineLogo } from "@sondine/ui/icon";
import { useEffect, useState } from "react";
import { m } from "../../paraglide/messages.js";
import { DiagnosticDialog } from "../settings/diagnostic-section";

// What shows while something loads (Téo, 2026-11-29: not a grey line in a
// corner). Nothing at first, so a quick answer never flashes; then the window
// waiting for core shows the mark, and a screen or a section a quiet spinner.
// Core silent too long: the window says so and offers to reload or report.

/** Before this, nothing shows: most answers come sooner. */
const SHOW_AFTER_MS = 300;
/** After this, waiting for core is told as a problem. */
const SLOW_AFTER_MS = 10_000;

function useElapsed(ms: number): boolean {
  const [done, setDone] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setDone(true), ms);
    return () => window.clearTimeout(timer);
  }, [ms]);
  return done;
}

/** The whole window, while the window waits for core (the router's pending state). */
export function WindowLoading({
  slowAfterMs = SLOW_AFTER_MS,
}: {
  /** The flow lab shows the slow start at once (`0`). */
  slowAfterMs?: number;
}) {
  const shown = useElapsed(SHOW_AFTER_MS);
  const slow = useElapsed(slowAfterMs);
  const [reporting, setReporting] = useState(false);
  return (
    <main
      aria-busy={!slow}
      className={cn(
        "flex min-h-dvh items-center justify-center bg-cte-canvas p-xl text-cte-text",
        "transition-opacity duration-motion-large ease-motion-large motion-reduce:transition-none",
        shown ? "opacity-100" : "opacity-0",
      )}
    >
      <div className="flex w-full max-w-[24rem] flex-col items-center gap-m text-center">
        <SondineLogo
          className={cn("w-[9rem]", !slow && "animate-pulse motion-reduce:animate-none")}
        />
        <p role="status" className="text-body-s text-cte-text-muted">
          {slow ? m.core_slow() : m.core_connecting()}
        </p>
        {slow ? (
          <div className="flex flex-wrap items-center justify-center gap-xs">
            <Button variant="secondary" onClick={() => setReporting(true)}>
              {m.error_page_report()}
            </Button>
            <Button onClick={() => window.location.reload()}>{m.error_page_reload()}</Button>
          </div>
        ) : null}
      </div>
      <DiagnosticDialog open={reporting} onOpenChange={setReporting} problem={m.core_slow()} />
    </main>
  );
}

/** A screen or a section loading: a spinner in its middle, said to a screen reader. */
export function Loading({ className }: { className?: string }) {
  const shown = useElapsed(SHOW_AFTER_MS);
  return (
    <div
      role="status"
      className={cn("flex items-center justify-center py-l text-cte-text-muted", className)}
    >
      <LoaderIcon
        aria-hidden
        className={cn(
          "animate-spin transition-opacity duration-motion motion-reduce:animate-none",
          shown ? "opacity-100" : "opacity-0",
        )}
      />
      <span className="sr-only">{m.loading()}</span>
    </div>
  );
}
