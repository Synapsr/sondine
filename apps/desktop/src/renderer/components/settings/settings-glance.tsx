import { useTheme } from "@sondine/ui";
import { useQuery } from "@tanstack/react-query";
import { orpc } from "../../core/orpc";
import { useLocale } from "../../i18n/locale";
import type { SettingsPage } from "../../routes/search-params";
import { m } from "../../paraglide/messages.js";
import { languageNames } from "../shell/language-switch";
import { themeNames } from "../shell/theme-switch";

// Settings at a glance (Téo, 2026-12-02: « l'état actuel visible d'un coup
// d'œil »): what each section is set to, on its row. All of it is read from
// what the Settings pages already read (never counted, ADR 042).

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
        ? compute.deviceMode === "light"
          ? m.compute_device_light()
          : m.compute_device()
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
  put("ai", on(chat?.enabled));
  put("agents", on(agents?.enabled));
  return summaries;
}
