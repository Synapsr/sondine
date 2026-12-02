import { useTheme } from "@sondine/ui";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import {
  BookOpenIcon,
  ChatIcon,
  ChevronRightIcon,
  DownloadIcon,
  InfoIcon,
  PhoneIcon,
  ShieldIcon,
  SparkleIcon,
  WaveformIcon,
} from "@sondine/ui/icon";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { orpc } from "../../core/orpc";
import { useLocale } from "../../i18n/locale";
import type { SettingsPage } from "../../routes/search-params";
import { m } from "../../paraglide/messages.js";
import { languageNames } from "../shell/language-switch";
import { themeNames } from "../shell/theme-switch";
import { sectionTitleClassName } from "./settings-rows";

// Settings at a glance (Téo, 2026-12-02: « l'état actuel visible d'un coup
// d'œil »): what each section is set to, on its row, and above them what
// leaves this Mac now, each with where to change it. All of it is read from
// what the Settings pages already read (never counted, ADR 042).

interface Leaving {
  readonly key: string;
  readonly icon: ReactNode;
  readonly label: string;
  readonly value: string;
  readonly page: SettingsPage;
  readonly setting: string;
}

/** What leaves this Mac now, as the settings the user turned on say. */
function useLeaving(): Leaving[] | undefined {
  const compute = useQuery(orpc.compute.get.queryOptions());
  const journal = useQuery(orpc.journal.day.queryOptions({ input: {} }));
  const agents = useQuery(orpc.agents.status.queryOptions());
  const chat = useQuery(orpc.chat.status.queryOptions());
  const phone = useQuery(orpc.phone.status.queryOptions());
  const usage = useQuery(orpc.usage.get.queryOptions());
  const status = useQuery(orpc.status.watch.experimental_liveOptions({ retry: true }));
  if (
    compute.data === undefined ||
    journal.data === undefined ||
    agents.data === undefined ||
    chat.data === undefined ||
    phone.data === undefined ||
    usage.data === undefined
  ) {
    return undefined;
  }
  const leaving: Leaving[] = [];
  const destination = compute.data.destination;
  if (destination !== "device") {
    leaving.push({
      key: "transcription",
      icon: <WaveformIcon />,
      label: m.settings_leaves_transcription(),
      value:
        destination === "beta" ? m.compute_beta() : (compute.data.own?.name ?? m.compute_own()),
      page: "transcription",
      setting: "where",
    });
  }
  const { state } = journal.data;
  if (state.enabled && state.writer !== "device") {
    leaving.push({
      key: "journal",
      icon: <BookOpenIcon />,
      label: m.settings_leaves_journal(),
      value: m.settings_leaves_claude(),
      page: "journal",
      setting: "journal-writer",
    });
  }
  if (agents.data.enabled) {
    leaving.push({
      key: "agents",
      icon: <SparkleIcon />,
      label: m.settings_leaves_agents(),
      value: m.settings_leaves_agents_value(),
      page: "agents",
      setting: "agents",
    });
  }
  if (chat.data.enabled) {
    leaving.push({
      key: "chat",
      icon: <ChatIcon />,
      label: m.settings_leaves_chat(),
      value: m.settings_leaves_chat_value(),
      page: "agents",
      setting: "chat",
    });
  }
  if (phone.data.enabled) {
    leaving.push({
      key: "phone",
      icon: <PhoneIcon />,
      label: m.settings_leaves_phone(),
      value: phone.data.tailnet ? m.settings_leaves_tailscale() : m.settings_leaves_local(),
      page: "phone",
      setting: phone.data.tailnet ? "tailscale" : "phone",
    });
  }
  if (usage.data.answer === "yes" && usage.data.sends) {
    leaving.push({
      key: "usage",
      icon: <ShieldIcon />,
      label: m.usage_title(),
      value: m.settings_leaves_daily(),
      page: "privacy",
      setting: "usage",
    });
  }
  if (status.data?.updates.searches === true) {
    leaving.push({
      key: "updates",
      icon: <DownloadIcon />,
      label: m.settings_updates_title(),
      value: m.settings_leaves_check(),
      page: "general",
      setting: "updates",
    });
  }
  return leaving;
}

const groupClassName = "flex flex-col corner-m bg-cte-canvas p-xxs ring-[1px] ring-neutral-4";
const rowClassName = "flex items-center gap-s corner-s p-s control-hover:bg-neutral-2 focus-ring";
const tileClassName =
  "flex size-[2rem] shrink-0 items-center justify-center corner-s bg-neutral-3 text-cte-text-muted";

/** « Ce qui sort de ce Mac »: each thing on, where it goes, a click to its setting. */
export function SettingsLeaving() {
  const leaving = useLeaving();
  if (leaving === undefined) return null;
  return (
    <section aria-labelledby="settings-leaves" className="flex flex-col gap-xs">
      <div className="flex items-center gap-xxs">
        <h2 id="settings-leaves" className={sectionTitleClassName}>
          {m.settings_leaves()}
        </h2>
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                tabIndex={0}
                aria-label={m.settings_leaves_what()}
                className="flex corner-full text-cte-text-muted focus-ring"
              />
            }
          >
            <InfoIcon />
          </TooltipTrigger>
          <TooltipPopup className="max-w-[18rem]">{m.settings_leaves_what()}</TooltipPopup>
        </Tooltip>
      </div>
      {leaving.length === 0 ? (
        <div className={groupClassName}>
          <p className="flex items-center gap-s p-s">
            <span aria-hidden className={tileClassName}>
              <ShieldIcon />
            </span>
            <span className="font-medium">{m.settings_leaves_none()}</span>
          </p>
        </div>
      ) : (
        <ul className={groupClassName}>
          {leaving.map((item) => (
            <li key={item.key}>
              <Link
                to="/settings/$page"
                params={{ page: item.page }}
                search={{ setting: item.setting }}
                className={rowClassName}
              >
                <span aria-hidden className={tileClassName}>
                  {item.icon}
                </span>
                <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
                <span className="truncate text-body-s text-cte-text-muted">{item.value}</span>
                <ChevronRightIcon aria-hidden className="shrink-0 text-cte-text-muted" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** « Activé » or « Désactivé », once known. */
const on = (value: boolean | undefined) =>
  value === undefined ? undefined : value ? m.settings_state_on() : m.settings_state_off();

/** What a section's row says of its state, where that is short and known. */
export function useSummaries(): Partial<Record<SettingsPage, string>> {
  const { locale } = useLocale();
  const { theme } = useTheme();
  const compute = useQuery(orpc.compute.get.queryOptions()).data;
  const journal = useQuery(orpc.journal.day.queryOptions({ input: {} })).data;
  const vocabulary = useQuery(orpc.vocabulary.list.queryOptions()).data;
  const live = useQuery(orpc.status.watch.experimental_liveOptions({ retry: true })).data?.live;
  const privacy = useQuery(orpc.privacy.status.queryOptions()).data;
  const recognition = useQuery(orpc.people.recognition.queryOptions()).data;
  const phone = useQuery(orpc.phone.status.queryOptions()).data;
  const agents = useQuery(orpc.agents.status.queryOptions()).data;
  const chat = useQuery(orpc.chat.status.queryOptions()).data;
  const summaries: Partial<Record<SettingsPage, string>> = {};
  const put = (page: SettingsPage, value: string | undefined) => {
    if (value !== undefined) summaries[page] = value;
  };
  put("general", `${languageNames[locale]()} · ${themeNames[theme]()}`);
  put(
    "transcription",
    compute === undefined
      ? undefined
      : compute.destination === "device"
        ? m.compute_device()
        : compute.destination === "beta"
          ? m.compute_beta()
          : (compute.own?.name ?? m.compute_own()),
  );
  put(
    "vocabulary",
    vocabulary === undefined
      ? undefined
      : m.settings_summary_words({ count: vocabulary.words.length }),
  );
  put("journal", on(journal?.state.enabled));
  put(
    "listening",
    live === undefined ? undefined : `${m.settings_live_short()} · ${on(live.enabled)}`,
  );
  put(
    "privacy",
    privacy === undefined || privacy.zones.length === 0
      ? undefined
      : m.settings_summary_zones({ count: privacy.zones.length }),
  );
  put("voices", on(recognition?.on));
  put(
    "phone",
    phone === undefined
      ? undefined
      : phone.enabled && phone.phones.length > 0
        ? m.settings_summary_phones({ count: phone.phones.length })
        : on(phone.enabled),
  );
  put(
    "agents",
    agents === undefined || chat === undefined ? undefined : on(agents.enabled || chat.enabled),
  );
  return summaries;
}
