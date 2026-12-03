import { Dialog, DialogClose, DialogPopup, DialogTitle } from "@sondine/ui/components/dialog";
import type { CSSProperties } from "react";
import { m } from "../../paraglide/messages.js";
import { AnswerText } from "../chat/answer-text";
import { SkySurface, SKY_VIOLET } from "../welcome/sky-surface";
import type { ReleaseNotes } from "./release-notes";

// « Nouveautés »: this version's notes as sondine.app/changelog shows a
// version (Téo, 2026-12-03). Its top on the changelog's violet sky, the
// number above the name in the display type; then the summary, and the
// changes by kind, a muted kind over each change's title and words. The
// changes rise in one after another, as they do on the site; at once under
// reduced motion.

/** How far apart two changes rise in, and the last delay (a long version waits no longer). */
const STEP_MS = 50;
const LAST_MS = 400;

export function WhatsNew({
  version,
  notes,
  open,
  onOpenChange,
}: {
  version: string;
  notes: ReleaseNotes;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  let order = 0;
  const rise = (): CSSProperties => ({
    animationDelay: `${Math.min((order += 1) * STEP_MS, LAST_MS)}ms`,
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="w-[min(40rem,calc(100vw-var(--space-xl)))] gap-zero overflow-hidden p-zero">
        <header className="sondine-sky-ink relative flex min-h-[9rem] shrink-0 flex-col justify-end gap-xxs overflow-hidden p-l">
          <SkySurface colors={SKY_VIOLET} className="absolute inset-zero" />
          <p className="relative text-body-s tabular-nums opacity-80">
            {m.update_card_version({ version })}
          </p>
          <DialogTitle className="relative font-display font-medium text-balance text-current text-display-s">
            {notes.title ?? m.update_card_updated()}
          </DialogTitle>
        </header>
        <div className="flex min-h-0 flex-col gap-xl overflow-y-auto p-l select-text">
          {notes.summary === null ? null : (
            <p className="text-body-l text-cte-text-muted text-pretty">{notes.summary}</p>
          )}
          {notes.groups.map((group) => (
            <section key={group.title} className="flex flex-col gap-m">
              <h3 className="font-medium text-body-s text-cte-text-muted">{group.title}</h3>
              <div className="flex flex-col gap-l">
                {group.changes.map((change, index) => (
                  <div
                    key={index}
                    style={rise()}
                    className="flex flex-col gap-xs motion-safe:animate-[sondine-rise_var(--motion-large-duration)_var(--motion-large-easing)_both]"
                  >
                    {change.title === null ? null : (
                      <h4 className="font-medium text-body-l text-balance">{change.title}</h4>
                    )}
                    {change.text === "" ? null : (
                      <div className="text-body-m text-cte-text-muted">
                        <AnswerText text={change.text} />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
        <footer className="flex shrink-0 justify-end border-t border-cte-border px-l py-s">
          <DialogClose>{m.update_close()}</DialogClose>
        </footer>
      </DialogPopup>
    </Dialog>
  );
}
