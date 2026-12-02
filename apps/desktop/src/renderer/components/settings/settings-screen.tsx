import { cn, resetSeen, useTheme } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import {
  BookOpenIcon,
  ChatIcon,
  ChevronRightIcon,
  ChipIcon,
  ClockIcon,
  FolderIcon,
  MicrophoneIcon,
  PenIcon,
  PhoneIcon,
  ShieldIcon,
  SlidersIcon,
  UsersIcon,
  WaveformIcon,
} from "@sondine/ui/icon";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useId, useState, type ReactNode } from "react";
import { orpc } from "../../core/orpc";
import { useLocale } from "../../i18n/locale";
import type { SettingsPage } from "../../routes/search-params";
import { m } from "../../paraglide/messages.js";
import { LanguageSwitch, languageNames } from "../shell/language-switch";
import { screenClassName, titleClassName } from "../shell/screen";
import { ThemeSwitch, themeNames } from "../shell/theme-switch";
import { StatusPanel } from "../status/status-screen";
import { UsageSection } from "../usage/usage";
import { VoiceReadSection } from "../voice-read/voice-read-panel";
import { AgentsSection } from "./agents-section";
import { BrowserSection } from "./browser-section";
import { CallOffersSection } from "./call-offers-section";
import { ChatSection } from "./chat-section";
import { CloudSection } from "./cloud-section";
import { useCompute } from "./compute-section";
import { TranscriptionSettings } from "./transcription-settings";
import { DiagnosticSection } from "./diagnostic-section";
import { DataSection } from "./data-section";
import { DictationSection } from "./dictation-section";
import { DictationVoiceSwitch } from "./dictation-voice-switch";
import { JournalSection } from "./journal-section";
import { LiveTextSection } from "./live-text-section";
import { LoginItemRow } from "./login-item-row";
import { SettingsGroup, SettingsRow } from "./settings-rows";
import { NotchSwitch } from "./notch-switch";
import { PhoneSection } from "./phone-section";
import { PrivacySection } from "./privacy-section";
import { RecognitionSwitch } from "./recognition-switch";
import { StatisticsSection } from "./statistics-section";
import { VocabularySection } from "./vocabulary-section";
import { UpdatesRows } from "../updates/updates";

// Settings (`/settings`, ADR 037; Téo, 2026-11-19: rows, not tabs): the main
// sections as rows in a few groups, each with its icon and, where it says
// something, its current state; a row opens the section's own page
// (`/settings/$page`), with the way back. « Général »: language,
// appearance, opening at login, updates, the first run seen again. « Transcription »: where it runs
// (ADR 040), the Cloud's plan once this Mac has a place (ADR 047) and this
// Mac's model (as in the first run). « Vocabulaire »: the
// words Sondine writes the user's way (ADR 046). « Journal du jour » (ADR 028). « Écoute »: call offers
// and near-live text. « Confidentialité »: what Sondine keeps (private
// zones, ADR 029), dictation apps, the sites a browser plays. « Voix »:
// recognition, the user's voice read (ADR 034), dictations, the notch.
// « iPhone » (ADR 008). « Agents »: the agents that read Sondine and the
// discussion with one (ADR 027). « Statistiques ». « Données »: a whole
// backup and its restore (ADR 048). « Avancé »: capture health, as the
// Status screen showed it.

interface Page {
  readonly id: SettingsPage;
  readonly icon: ReactNode;
  readonly title: () => string;
  readonly content: () => ReactNode;
}

/** The Cloud's plan, once this Mac has a place there (ADR 047). */
function CloudPlan() {
  const compute = useCompute();
  return compute.data?.beta.joined === true ? (
    <Part title={m.cloud_title()}>
      <CloudSection />
    </Part>
  ) : null;
}

/** Shows every help window again; says so until the page changes. */
function HintsAgainButton() {
  const [done, setDone] = useState(false);
  return (
    <Button
      variant="secondary"
      disabled={done}
      onClick={() => {
        resetSeen();
        setDone(true);
      }}
    >
      {done ? m.settings_hints_again_done() : m.settings_hints_again()}
    </Button>
  );
}

const PAGES: Record<SettingsPage, Page> = {
  general: {
    id: "general",
    icon: <SlidersIcon />,
    title: () => m.settings_tab_general(),
    content: () => (
      <>
        <SettingsGroup>
          <SettingsRow label={m.language_label()} control={<LanguageSwitch />} />
          <SettingsRow label={m.theme_label()} control={<ThemeSwitch />} />
          <LoginItemRow />
        </SettingsGroup>
        <SettingsGroup title={m.settings_updates_title()}>
          <UpdatesRows />
        </SettingsGroup>
        {/* The first run, seen again (ADR 037 amended): nothing reset, listening left as it is. */}
        <SettingsGroup title={m.settings_welcome_title()}>
          <SettingsRow
            label={m.settings_welcome_again()}
            description={m.settings_welcome_again_hint()}
            control={
              <Button
                variant="secondary"
                render={<Link to="/welcome" search={{ again: true }} />}
                nativeButton={false}
              >
                {m.settings_welcome_again_open()}
              </Button>
            }
          />
          {/* The help behind a click, once understood, comes back (ADR 057). */}
          <SettingsRow label={m.settings_hints_again()} control={<HintsAgainButton />} />
        </SettingsGroup>
      </>
    ),
  },
  transcription: {
    id: "transcription",
    icon: <WaveformIcon />,
    title: () => m.settings_transcription_title(),
    content: () => (
      <>
        <TranscriptionSettings part={(title, body) => <Part title={title}>{body}</Part>} />
        <CloudPlan />
      </>
    ),
  },
  vocabulary: {
    id: "vocabulary",
    icon: <PenIcon />,
    title: () => m.settings_vocabulary_title(),
    content: () => <VocabularySection />,
  },
  journal: {
    id: "journal",
    icon: <BookOpenIcon />,
    title: () => m.settings_journal_title(),
    content: () => <JournalSection />,
  },
  listening: {
    id: "listening",
    icon: <MicrophoneIcon />,
    title: () => m.settings_listening_title(),
    content: () => (
      <SettingsGroup>
        <CallOffersSection />
        <LiveTextSection />
      </SettingsGroup>
    ),
  },
  privacy: {
    id: "privacy",
    icon: <ShieldIcon />,
    title: () => m.settings_privacy_title(),
    content: () => (
      <>
        <PrivacySection />
        <SettingsGroup>
          <UsageSection />
        </SettingsGroup>
        <Part title={m.settings_dictation_title()}>
          <DictationSection />
        </Part>
        <Part title={m.settings_browser_title()}>
          <BrowserSection />
        </Part>
      </>
    ),
  },
  voices: {
    id: "voices",
    icon: <UsersIcon />,
    title: () => m.settings_voices_title(),
    content: () => (
      <>
        <SettingsGroup>
          <RecognitionSwitch />
          <VoiceReadSection />
          <DictationVoiceSwitch />
          <NotchSwitch />
        </SettingsGroup>
      </>
    ),
  },
  phone: {
    id: "phone",
    icon: <PhoneIcon />,
    title: () => m.settings_phone_title(),
    content: () => <PhoneSection />,
  },
  agents: {
    id: "agents",
    icon: <ChatIcon />,
    title: () => m.agents_title(),
    content: () => (
      <>
        <AgentsSection />
        {/* Its row says what it is: no title above it. */}
        <ChatSection />
      </>
    ),
  },
  statistics: {
    id: "statistics",
    icon: <ClockIcon />,
    title: () => m.settings_tab_statistics(),
    content: () => <StatisticsSection />,
  },
  data: {
    id: "data",
    icon: <FolderIcon />,
    title: () => m.settings_data_title(),
    content: () => <DataSection />,
  },
  advanced: {
    id: "advanced",
    icon: <ChipIcon />,
    title: () => m.settings_tab_advanced(),
    content: () => (
      <>
        <StatusPanel />
        <Part title={m.diagnostic_title()}>
          <DiagnosticSection />
        </Part>
      </>
    ),
  },
};

/** What ⌘K matches for each page, in both languages, besides its title (Téo, 2026-11-29). */
const KEYWORDS: Record<SettingsPage, readonly string[]> = {
  general: [
    "language",
    "langue",
    "theme",
    "thème",
    "dark",
    "sombre",
    "login",
    "connexion",
    "update",
    "mise à jour",
    "version",
    "welcome",
    "accueil",
    "onboarding",
    "bienvenue",
  ],
  transcription: [
    "model",
    "modèle",
    "cloud",
    "server",
    "serveur",
    "machine",
    "download",
    "télécharger",
  ],
  vocabulary: ["word", "mot", "spelling", "orthographe", "import"],
  journal: ["journal", "commitments", "engagements", "claude", "summary", "résumé"],
  listening: ["call", "appel", "notification", "live", "direct", "text", "texte"],
  privacy: [
    "privacy",
    "confidentialité",
    "zone",
    "delete",
    "supprimer",
    "statistics",
    "statistiques",
    "dictation",
    "dictée",
    "browser",
    "navigateur",
    "extension",
  ],
  voices: ["voice", "voix", "recognition", "reconnaissance", "notch", "encoche", "read", "lecture"],
  phone: ["iphone", "phone", "téléphone", "pair", "appairer", "tailscale"],
  agents: ["agent", "mcp", "claude", "chat", "discussion", "key", "clé"],
  statistics: ["statistics", "statistiques", "usage", "time", "temps"],
  data: ["backup", "sauvegarde", "restore", "restaurer", "export"],
  advanced: ["status", "état", "advanced", "avancé", "helper", "permissions", "diagnostic"],
};

/** Every page of Settings, for the command palette: its title, icon and words. */
export function settingsPagesForPalette() {
  return GROUPS.flat().map((id) => ({
    id,
    title: PAGES[id].title(),
    icon: PAGES[id].icon,
    keywords: KEYWORDS[id],
  }));
}

const GROUPS: readonly (readonly SettingsPage[])[] = [
  ["general", "transcription", "vocabulary", "journal"],
  ["listening", "privacy", "voices"],
  ["phone", "agents"],
  ["statistics", "data", "advanced"],
];

/** A titled part of a section's page. */
function Part({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-s">
      {/* Quiet, as a settings group's title (settings-rows.tsx). */}
      <h2 id={id} className="font-body font-medium text-body-s text-cte-text-muted">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function SettingsScreen() {
  const summaries = useSummaries();
  return (
    <div className={screenClassName}>
      <h1 className={titleClassName}>{m.nav_settings()}</h1>
      <nav aria-label={m.nav_settings()} className="flex flex-col gap-m">
        {GROUPS.map((group) => (
          <ul
            key={group.join()}
            className="flex flex-col corner-m bg-cte-canvas p-xxs ring-[1px] ring-neutral-4"
          >
            {group.map((id) => (
              <li key={id}>
                <Link
                  to="/settings/$page"
                  params={{ page: id }}
                  className="flex items-center gap-s corner-s p-s control-hover:bg-neutral-2 focus-ring"
                >
                  <span
                    aria-hidden
                    className="flex size-[2rem] shrink-0 items-center justify-center corner-s bg-neutral-3 text-cte-text-muted"
                  >
                    {PAGES[id].icon}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium">{PAGES[id].title()}</span>
                  {summaries[id] === undefined ? null : (
                    <span className="truncate text-body-s text-cte-text-muted">
                      {summaries[id]}
                    </span>
                  )}
                  <ChevronRightIcon aria-hidden className="shrink-0 text-cte-text-muted" />
                </Link>
              </li>
            ))}
          </ul>
        ))}
      </nav>
    </div>
  );
}

/** What a row says of its section's state, where that is short and known. */
function useSummaries(): Partial<Record<SettingsPage, string>> {
  const { locale } = useLocale();
  const { theme } = useTheme();
  const journal = useQuery(orpc.journal.day.queryOptions({ input: {} }));
  const enabled = journal.data?.state.enabled;
  return {
    general: `${languageNames[locale]()} · ${themeNames[theme]()}`,
    ...(enabled === undefined
      ? {}
      : { journal: enabled ? m.settings_state_on() : m.settings_state_off() }),
  };
}

const pageRoute = getRouteApi("/shell/settings/$page");

export function SettingsPageScreen() {
  const { page } = pageRoute.useParams();
  const section = PAGES[page];
  return (
    <div className={screenClassName}>
      <h1 className={titleClassName}>{section.title()}</h1>
      {/* One column for every page (Téo, 2026-11-29): rows, cards and models end on one edge;
          the statistics' charts keep the screen's width. */}
      <div
        className={cn(
          "flex w-full flex-col gap-xl",
          page === "statistics" ? null : "max-w-[40rem]",
        )}
      >
        {section.content()}
      </div>
    </div>
  );
}
