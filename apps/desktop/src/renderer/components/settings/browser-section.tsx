import type { BrowserState, BrowserStatus } from "@sondine/api";
import { Button } from "@sondine/ui/components/button";
import { Badge } from "@sondine/ui/components/badge";
import {
  Dialog,
  DialogClose,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "@sondine/ui/components/dialog";
import { HintDemo, HintDemoStep } from "@sondine/ui/components/hint";
import { DownloadIcon, VideoIcon } from "@sondine/ui/icon";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { dayClock } from "../../lib/labels";
import { olderVersion } from "../../lib/version";
import { Loading } from "../shell/loading-screen";
import { m } from "../../paraglide/messages.js";
import { SettingsSwitchRow } from "./settings-rows";
import { AppIcon } from "../shell/app-icon";

// « Navigateurs » (ADR 023): whether Sondine's browser extension may say
// which tab plays sound (off until the user turns it on and adds the
// extension), and the browsers installed here with their link: open or
// not, when the extension last spoke, and whether it is older than the one
// Sondine carries. The extension is not on a store yet: « Installer
// l'extension » opens a short guide, the folder in the Finder, the browser's
// steps, and the link seen coming (Téo, 2026-12-02). What Sondine keeps of
// each site is a private zone (Confidentialité, ADR 029).

/** How often the browsers' links read again while Settings is open. */
const REFRESH_MS = 5_000;
/** An extension from 0.2.0 speaks at least every minute while linked; past this it is silent. */
const SILENT_AFTER_MS = 150_000;

/** What a browser's link is doing, in words, and whether that is good news. */
function linkState(browser: BrowserState, nowMs: number): { text: string; live: boolean } {
  const heard = browser.lastHeardAtMs;
  if (browser.links > 0) {
    const linked =
      browser.links > 1
        ? m.settings_browser_links({ count: browser.links })
        : m.settings_browser_linked();
    if (heard === null) return { text: linked, live: true };
    if (nowMs - heard <= SILENT_AFTER_MS) {
      return {
        text: m.settings_browser_heard({ state: linked, when: dayClock(heard, nowMs) }),
        live: true,
      };
    }
    return {
      text: m.settings_browser_silent({ state: linked, when: dayClock(heard, nowMs) }),
      live: false,
    };
  }
  return heard === null
    ? { text: m.settings_browser_unheard(), live: false }
    : { text: m.settings_browser_last_heard({ when: dayClock(heard, nowMs) }), live: false };
}

export function BrowserSection() {
  const queryClient = useQueryClient();
  const status = useQuery({ ...orpc.browser.status.queryOptions(), refetchInterval: REFRESH_MS });
  const store = {
    onSuccess: (next: BrowserStatus) =>
      queryClient.setQueryData(orpc.browser.status.queryKey(), next),
  };
  const setEnabled = useMutation(orpc.browser.setEnabled.mutationOptions(store));
  const show = useMutation(orpc.browser.showExtension.mutationOptions());
  const data = status.data;
  const error = setEnabled.error ?? show.error;
  const list =
    data === undefined || !data.enabled ? null : data.browsers.length === 0 ? (
      <p className="text-body-s text-cte-text-muted">{m.settings_browser_none()}</p>
    ) : (
      <BrowserList status={data} readAt={status.dataUpdatedAt} />
    );
  return (
    <div className="flex max-w-[40rem] flex-col gap-s">
      {/* Its name and the switch; what the extension reads, behind the « i » (Téo, 2026-12-02). */}
      <SettingsSwitchRow
        label={m.settings_browser_switch()}
        description={
          data !== undefined && !data.available ? m.settings_browser_unavailable() : undefined
        }
        info={m.settings_browser_detail()}
        checked={data === undefined ? undefined : data.enabled}
        disabled={!(data?.available ?? false) || setEnabled.isPending}
        onCheckedChange={(checked) => setEnabled.mutate({ enabled: checked })}
      />
      {data === undefined && status.isError ? (
        <p role="alert" className="text-body-s text-error">
          {errorMessage(status.error)}
        </p>
      ) : data === undefined ? (
        <Loading />
      ) : !data.enabled ? (
        <BrowserDemo />
      ) : (
        // Close under its switch (Téo, 2026-12-02: too far apart).
        <div className="-mt-s flex flex-col gap-s">
          {list}
          {/* Not on a store yet: the extension is the folder this Sondine carries; a short guide. */}
          <Dialog>
            <DialogTrigger render={<Button variant="secondary" className="self-start" />}>
              <DownloadIcon />
              {m.settings_browser_install()}
            </DialogTrigger>
            <DialogPopup className="w-[min(30rem,calc(100vw-var(--space-xl)))]">
              <DialogTitle>{m.settings_browser_install()}</DialogTitle>
              <ol className="flex flex-col gap-s">
                <Step number={1}>
                  <span>{m.settings_browser_step_show()}</span>
                  <Button
                    variant="secondary"
                    className="self-start"
                    isPending={show.isPending}
                    onClick={() => show.mutate({})}
                  >
                    {m.settings_browser_show()}
                  </Button>
                </Step>
                <Step number={2}>{m.settings_browser_step_developer()}</Step>
                <Step number={3}>{m.settings_browser_step_load()}</Step>
                <Step number={4}>{m.settings_browser_step_back()}</Step>
              </ol>
              {list}
              <p className="text-body-xs text-cte-text-muted">{m.settings_browser_access()}</p>
              <DialogClose variant="primary" className="w-full">
                {m.settings_browser_done()}
              </DialogClose>
            </DialogPopup>
          </Dialog>
        </div>
      )}
      {error === null ? null : (
        <p role="alert" className="text-body-s text-error">
          {errorMessage(error)}
        </p>
      )}
    </div>
  );
}

/**
 * What the link does, seen before it is on (Téo, 2026-12-02: « c'est vraiment
 * cool », show it): a tab playing a talk, then what Sondine keeps of it. The
 * app's own parts on invented words, as the help windows' demos.
 */
function BrowserDemo() {
  return (
    <HintDemo className="min-h-zero">
      <HintDemoStep className="flex items-center gap-s">
        <VideoIcon className="shrink-0 text-cte-text-muted" />
        <span className="min-w-0 flex-1 truncate font-medium">
          {m.settings_browser_demo_title()}
        </span>
        <span className="text-cte-text-muted">youtube.com</span>
      </HintDemoStep>
      <HintDemoStep at={1200} className="text-cte-text-muted">
        {m.settings_browser_demo_then()}
      </HintDemoStep>
      <HintDemoStep at={2300} className="flex flex-wrap items-center gap-xs">
        <Badge>{m.settings_browser_demo_page()}</Badge>
        <Badge>{m.settings_browser_demo_at()}</Badge>
      </HintDemoStep>
    </HintDemo>
  );
}

/** One step of the guide: its number in a small round, its words, its action. */
function Step({ number, children }: { number: number; children: ReactNode }) {
  return (
    <li className="flex items-start gap-s">
      <span
        aria-hidden
        className="flex size-l shrink-0 items-center justify-center corner-full bg-neutral-3 font-medium text-body-s tabular-nums"
      >
        {number}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-xs pt-[calc((var(--space-l)-var(--line-m))/2)]">
        {children}
      </span>
    </li>
  );
}

/** The browsers here and their link, read again every few seconds. */
function BrowserList({ status, readAt }: { status: BrowserStatus; readAt: number }) {
  return (
    <ul className="flex flex-col">
      {status.browsers.map((browser) => {
        // As of the last read, which renders again every few seconds.
        const state = linkState(browser, readAt);
        const outdated =
          browser.extension !== null &&
          status.extension !== null &&
          olderVersion(browser.extension, status.extension);
        return (
          <li key={browser.bundleId} className="flex flex-col gap-xxs py-xs">
            <div className="flex items-center gap-s">
              <AppIcon
                app={{ bundleId: browser.bundleId }}
                name={browser.name}
                className="size-l"
              />
              <span className="min-w-0 flex-1 truncate">{browser.name}</span>
              <span
                className={
                  state.live ? "text-body-s text-success" : "text-body-s text-cte-text-muted"
                }
              >
                {state.text}
              </span>
            </div>
            {outdated && browser.extension !== null && status.extension !== null ? (
              <p className="ps-[calc(var(--space-l)+var(--space-s))] text-body-xs text-cte-text-muted">
                {m.settings_browser_outdated({
                  version: browser.extension,
                  browser: browser.name,
                  current: status.extension,
                })}
              </p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
