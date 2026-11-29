import { Button } from "@sondine/ui/components/button";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@sondine/ui/components/collapsible";
import { WarningIcon } from "@sondine/ui/icon";
import { useState } from "react";
import { errorMessage } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { DiagnosticDialog } from "../settings/diagnostic-section";

// What the window shows when a screen breaks (Téo, 2026-11-29: a page, not a
// red line). The window broke, not the listening: core keeps capturing. One
// button reloads the window; « Signaler le problème » opens the diagnostic
// (ADR 042) with what broke at its head, sent from the user's own mail or
// copied; Sondine sends nothing. The details stay folded.

/** What broke, as the diagnostic says it: the message, then where it was thrown. */
export function problemText(error: unknown): string {
  // A thrown Error says itself, with where; anything else as the window words errors.
  if (error instanceof Error)
    return error.stack?.includes(error.message)
      ? error.stack
      : `${error.message}\n${error.stack ?? ""}`.trim();
  return errorMessage(error);
}

export function ErrorScreen({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const [reporting, setReporting] = useState(false);
  const problem = problemText(error);
  return (
    <main className="flex min-h-dvh items-center justify-center bg-cte-canvas p-xl text-cte-text">
      <div className="flex w-full max-w-[28rem] flex-col items-center gap-l text-center">
        <span
          aria-hidden
          className="flex size-[3rem] items-center justify-center corner-full bg-neutral-3 text-cte-text-muted"
        >
          <WarningIcon />
        </span>
        <div className="flex flex-col gap-xs">
          <h1 className="font-display font-heavy text-display-xs">{m.error_page_title()}</h1>
          <p className="text-cte-text-muted">{m.error_page_detail()}</p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-xs">
          <Button variant="secondary" onClick={() => setReporting(true)}>
            {m.error_page_report()}
          </Button>
          <Button onClick={onRetry}>{m.error_page_reload()}</Button>
        </div>
        <Collapsible className="w-full">
          <CollapsibleTrigger className="mx-auto w-fit gap-xxs text-body-s text-cte-text-muted">
            {m.error_page_details()}
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <pre className="max-h-[30vh] overflow-y-auto corner-s bg-neutral-2 p-s text-start font-data text-body-xs whitespace-pre-wrap select-text">
              {problem}
            </pre>
          </CollapsiblePanel>
        </Collapsible>
      </div>
      <DiagnosticDialog open={reporting} onOpenChange={setReporting} problem={problem} />
    </main>
  );
}
