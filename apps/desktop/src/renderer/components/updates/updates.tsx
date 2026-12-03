import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { CheckIcon } from "@sondine/ui/icon";
import { Switch } from "@sondine/ui/components/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { CHANGELOG_PAGE } from "../../../shared/updates";
import { InfoLabel, SettingsRow } from "../settings/settings-rows";
import { SkySurface, SKY_VIOLET } from "../welcome/sky-surface";
import { readReleaseNotes } from "./release-notes";
import { asksForUpdates, updateView } from "./update-view";
import { WhatsNew } from "./whats-new";

// Updates (ADR 045): the question, asked once (the first run, or the sidebar),
// with « Oui » the primary button (ADR 045 amended); the switch in Settings with what is going on; and
// the note once Sondine was updated.

declare const RELEASE_NOTES: string | undefined;

/** This version's section of the CHANGELOG, as the build put it in (electron.vite.config.ts). */
const releaseNotes = typeof RELEASE_NOTES === "string" ? RELEASE_NOTES : "";

export function useUpdates() {
  return useQuery(orpc.status.watch.experimental_liveOptions({ retry: true })).data?.updates;
}

/**
 * The two answers: « Oui » the primary one, « Non » just as near (Téo,
 * 2026-11-29, ADR 045 amended): nothing is downloaded without that yes.
 */
export function UpdateAnswers({
  onAnswered,
  current = null,
  className,
}: {
  onAnswered?: () => void;
  /** The answer in force, checked (the first run seen again): giving it again changes nothing. */
  current?: boolean | null;
  className?: string;
}) {
  const set = useMutation(orpc.updates.setAutomatic.mutationOptions());
  const answer = (automatic: boolean) => {
    if (current === automatic) onAnswered?.();
    else set.mutate({ automatic }, onAnswered === undefined ? {} : { onSuccess: onAnswered });
  };
  return (
    <>
      <div className={cn("grid grid-cols-2 gap-xs", className)}>
        <Button
          variant="secondary"
          aria-pressed={current === null ? undefined : !current}
          disabled={set.isPending}
          onClick={() => answer(false)}
        >
          {current === false ? <CheckIcon aria-hidden /> : null}
          {m.update_no()}
        </Button>
        <Button
          aria-pressed={current === null ? undefined : current}
          disabled={set.isPending}
          onClick={() => answer(true)}
        >
          {current === true ? <CheckIcon aria-hidden /> : null}
          {m.update_yes()}
        </Button>
      </div>
      {set.error === null ? null : (
        <p role="alert" className="text-body-s text-error">
          {errorMessage(set.error)}
        </p>
      )}
    </>
  );
}

const cardClassName = "flex flex-col gap-xs corner-s bg-cte-canvas p-s ring-[1px] ring-neutral-4";

/** Asked once, in the sidebar, of an install that had no first run to ask it. */
export function SidebarUpdateQuestion() {
  const updates = useUpdates();
  if (!asksForUpdates(updates)) return null;
  return (
    <section aria-label={m.settings_updates_title()} className={cardClassName}>
      <h2 className="font-body font-medium text-body-s">{m.update_question()}</h2>
      {/* The one line is enough in the sidebar (Téo, 2026-12-02); the rest is in Settings. */}
      <p className="text-body-xs text-cte-text-muted">{m.update_short()}</p>
      <UpdateAnswers />
    </section>
  );
}

/** This version's notes, read once (release-notes.ts). */
const notes = readReleaseNotes(releaseNotes);

/**
 * « Sondine a été mise à jour », until the user closes it: on the violet sky
 * of the site's changelog, the version and its name in the site's display
 * type, « Fermer » on the left and « Nouveautés » on the right (Téo,
 * 2026-12-03: « reprendre la DA du changelog du site »).
 */
export function SidebarUpdateNote() {
  const updates = useUpdates();
  const close = useMutation(orpc.updates.closeNote.mutationOptions());
  const [open, setOpen] = useState(false);
  const version = updates?.updated ?? null;
  if (version === null) return null;
  const hasNotes = notes.groups.length > 0 || notes.summary !== null;
  return (
    <section
      aria-labelledby="update-note-title"
      className="sondine-sky-ink relative overflow-hidden corner-m shadow-s ring-[1px] ring-neutral-4-transparent"
    >
      <SkySurface colors={SKY_VIOLET} className="absolute inset-zero" />
      <div className="relative flex flex-col gap-s p-s">
        <div className="flex flex-col gap-xxs">
          <p className="text-body-xs tabular-nums opacity-80">
            {m.update_card_version({ version })}
          </p>
          <h2
            id="update-note-title"
            className="font-display font-medium text-balance text-display-xxs"
          >
            {notes.title ?? m.update_card_updated()}
          </h2>
        </div>
        <div className="flex gap-xs">
          <Button
            variant="ghost"
            className={cn("sky-glass", hasNotes ? "shrink-0" : "flex-1")}
            disabled={close.isPending}
            onClick={() => close.mutate({})}
          >
            {m.update_close()}
          </Button>
          {hasNotes ? (
            // The ghost's inset, so both labels hold on the sidebar's width.
            <Button className="min-w-0 flex-1 px-s" onClick={() => setOpen(true)}>
              {m.update_whats_new()}
            </Button>
          ) : null}
        </div>
      </div>
      {hasNotes ? (
        <WhatsNew version={version} notes={notes} open={open} onOpenChange={setOpen} />
      ) : null}
    </section>
  );
}

/** Settings ▸ Général ▸ Mises à jour. */
/**
 * Settings ▸ Général: « Mettre à jour automatiquement » (ADR 045) and the
 * version, as two rows (settings-rows.tsx): what happens in one line, the
 * state and « Vérifier maintenant » on the version's row.
 */
export function UpdatesRows() {
  const updates = useUpdates();
  const set = useMutation(orpc.updates.setAutomatic.mutationOptions());
  const check = useMutation(orpc.updates.check.mutationOptions());
  const install = useMutation(orpc.updates.install.mutationOptions());
  const view = updates === undefined ? null : updateView(updates);
  const error = set.error ?? check.error ?? install.error;
  return (
    <>
      {/* What it does and who sees it, behind the « i » (the first run's question says it in full). */}
      <SettingsRow
        label={
          <InfoLabel
            info={
              updates?.automatic === null && updates.searches
                ? m.update_search_only()
                : m.update_what()
            }
          >
            {m.settings_updates()}
          </InfoLabel>
        }
        description={view?.blocked ?? undefined}
        control={
          <Switch
            aria-label={m.settings_updates()}
            checked={updates?.automatic === true}
            disabled={updates === undefined || set.isPending}
            onCheckedChange={(checked) => set.mutate({ automatic: checked })}
          />
        }
      />
      {updates === undefined || view === null ? null : (
        <SettingsRow
          label={m.settings_updates_version_short({ version: updates.current })}
          description={
            view.problem !== null || error !== null ? (
              <span role="alert" className="text-error">
                {view.problem ?? (error === null ? null : errorMessage(error))}
              </span>
            ) : view.short === null ? undefined : view.short === view.state ? (
              view.short
            ) : (
              // Why a ready version waits, under the pointer.
              <Tooltip>
                <TooltipTrigger render={<span tabIndex={0} className="corner-xs focus-ring" />}>
                  {view.short}
                </TooltipTrigger>
                <TooltipPopup className="max-w-[20rem]">{view.state}</TooltipPopup>
              </Tooltip>
            )
          }
          control={
            <div className="flex items-center gap-xs">
              {updates.available === null ? (
                <>
                  {/* Every version's notes, at any time (0.15.0); main opens the site in the
                      default browser. */}
                  <Button
                    variant="ghost"
                    nativeButton={false}
                    render={<a href={CHANGELOG_PAGE} target="_blank" rel="noreferrer" />}
                  >
                    {m.update_all_news()}
                  </Button>
                  <Button
                    variant="secondary"
                    isPending={updates.phase === "checking" || check.isPending}
                    onClick={() => check.mutate({})}
                  >
                    {m.settings_updates_check()}
                  </Button>
                </>
              ) : (
                // What is new, quietly; main opens it in the default browser, never in Sondine.
                <Button
                  variant="ghost"
                  nativeButton={false}
                  render={<a href={updates.available.url} target="_blank" rel="noreferrer" />}
                >
                  {m.update_whats_new()}
                </Button>
              )}
              {/* A click is the yes for this version (ADR 045 amended): downloaded, checked,
                  installed as soon as nothing would be cut, and Sondine starts again. */}
              {view.updatable ? (
                <Button isPending={install.isPending} onClick={() => install.mutate({})}>
                  {m.update_now()}
                </Button>
              ) : null}
            </div>
          }
        />
      )}
    </>
  );
}
