import { cn, resetSeen } from "@sondine/ui";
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
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { SettingsPage } from "../../routes/search-params";
import { m } from "../../paraglide/messages.js";
import { LanguageSwitch } from "../shell/language-switch";
import { screenClassName, titleClassName } from "../shell/screen";
import { ThemeSwitch } from "../shell/theme-switch";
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
import { SettingsFindField, SettingsFound, useFindKey, useSettingsFind } from "./settings-find";
import { SettingsLeaving, useSummaries } from "./settings-glance";
import { PAGE_WORDS, SETTINGS } from "./settings-index";
import { landOnSetting } from "./settings-landing";
import { SettingAnchor, SettingsGroup, SettingsRow } from "./settings-rows";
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
    <SettingAnchor id="cloud">
      <Part title={m.cloud_title()}>
        <CloudSection />
      </Part>
    </SettingAnchor>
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
          <SettingsRow anchor="language" label={m.language_label()} control={<LanguageSwitch />} />
          <SettingsRow anchor="theme" label={m.theme_label()} control={<ThemeSwitch />} />
          <SettingAnchor id="login-item">
            <LoginItemRow />
          </SettingAnchor>
        </SettingsGroup>
        <SettingAnchor id="updates">
          <SettingsGroup title={m.settings_updates_title()}>
            <UpdatesRows />
          </SettingsGroup>
        </SettingAnchor>
        {/* The first run, seen again (ADR 037 amended): nothing reset, listening left as it is. */}
        <SettingsGroup title={m.settings_welcome_title()}>
          <SettingsRow
            anchor="welcome"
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
          <SettingsRow
            anchor="hints"
            label={m.settings_hints_again()}
            control={<HintsAgainButton />}
          />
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
        <SettingAnchor id="where">
          <TranscriptionSettings part={(title, body) => <Part title={title}>{body}</Part>} />
        </SettingAnchor>
        <CloudPlan />
      </>
    ),
  },
  vocabulary: {
    id: "vocabulary",
    icon: <PenIcon />,
    title: () => m.settings_vocabulary_title(),
    content: () => (
      <SettingAnchor id="vocabulary">
        <VocabularySection />
      </SettingAnchor>
    ),
  },
  journal: {
    id: "journal",
    icon: <BookOpenIcon />,
    title: () => m.settings_journal_title(),
    content: () => (
      <SettingAnchor id="journal">
        <JournalSection />
      </SettingAnchor>
    ),
  },
  listening: {
    id: "listening",
    icon: <MicrophoneIcon />,
    title: () => m.settings_listening_title(),
    content: () => (
      <SettingsGroup>
        <SettingAnchor id="call-offers">
          <CallOffersSection />
        </SettingAnchor>
        <SettingAnchor id="live">
          <LiveTextSection />
        </SettingAnchor>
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
        <SettingAnchor id="usage">
          <SettingsGroup>
            <UsageSection />
          </SettingsGroup>
        </SettingAnchor>
        <SettingAnchor id="dictation">
          <Part title={m.settings_dictation_title()}>
            <DictationSection />
          </Part>
        </SettingAnchor>
        <SettingAnchor id="browser">
          <Part title={m.settings_browser_title()}>
            <BrowserSection />
          </Part>
        </SettingAnchor>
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
          <SettingAnchor id="recognition">
            <RecognitionSwitch />
          </SettingAnchor>
          <SettingAnchor id="voice-read">
            <VoiceReadSection />
          </SettingAnchor>
          <SettingAnchor id="dictation-voice">
            <DictationVoiceSwitch />
          </SettingAnchor>
          <SettingAnchor id="notch">
            <NotchSwitch />
          </SettingAnchor>
        </SettingsGroup>
      </>
    ),
  },
  phone: {
    id: "phone",
    icon: <PhoneIcon />,
    title: () => m.settings_phone_title(),
    content: () => (
      <SettingAnchor id="phone">
        <PhoneSection />
      </SettingAnchor>
    ),
  },
  agents: {
    id: "agents",
    icon: <ChatIcon />,
    title: () => m.agents_title(),
    content: () => (
      <>
        <SettingAnchor id="agents">
          <AgentsSection />
        </SettingAnchor>
        {/* Its row says what it is: no title above it. */}
        <SettingAnchor id="chat">
          <ChatSection />
        </SettingAnchor>
      </>
    ),
  },
  statistics: {
    id: "statistics",
    icon: <ClockIcon />,
    title: () => m.settings_tab_statistics(),
    content: () => (
      <SettingAnchor id="statistics">
        <StatisticsSection />
      </SettingAnchor>
    ),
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
        <SettingAnchor id="status">
          <StatusPanel />
        </SettingAnchor>
        <SettingAnchor id="diagnostic">
          <Part title={m.diagnostic_title()}>
            <DiagnosticSection />
          </Part>
        </SettingAnchor>
      </>
    ),
  },
};

/** Every page of Settings, for the command palette: its title, icon and words. */
export function settingsPagesForPalette() {
  return GROUPS.flat().map((id) => ({
    id,
    title: PAGES[id].title(),
    icon: PAGES[id].icon,
    keywords: [
      ...PAGE_WORDS[id],
      ...SETTINGS.filter((entry) => entry.page === id).flatMap((entry) => [
        entry.label(),
        ...entry.words,
      ]),
    ],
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

const pageTitle = (page: SettingsPage) => PAGES[page].title();
const pageIcon = (page: SettingsPage) => PAGES[page].icon;

const homeRoute = getRouteApi("/shell/settings");

export function SettingsScreen() {
  const summaries = useSummaries();
  const { q } = homeRoute.useSearch();
  const find = useSettingsFind(q ?? "", pageTitle);
  const field = useRef<HTMLInputElement>(null);
  useFindKey(() => {
    field.current?.focus();
    field.current?.select();
  });
  const finding = find.query.trim().length >= 2;
  return (
    <div className={screenClassName}>
      <h1 className={titleClassName}>{m.nav_settings()}</h1>
      <div className="flex w-full max-w-[40rem] flex-col gap-l">
        <SettingsFindField
          query={find.query}
          onQuery={find.setQuery}
          autoFocus={q !== undefined}
          onKeyDown={find.onKeyDown}
          inputRef={field}
        />
        {finding ? (
          <SettingsFound
            query={find.query}
            found={find.found}
            active={find.active}
            onActive={find.setActive}
            pageTitle={pageTitle}
            pageIcon={pageIcon}
          />
        ) : (
          <>
            <SettingsLeaving />
            <nav aria-label={m.nav_settings()} className="flex flex-col gap-m">
              {GROUPS.map((group) => (
                <ul key={group.join()} className={groupClassName}>
                  {group.map((id) => (
                    <li key={id}>
                      <PageLink page={id} summary={summaries[id]} />
                    </li>
                  ))}
                </ul>
              ))}
            </nav>
          </>
        )}
      </div>
    </div>
  );
}

const groupClassName = "flex flex-col corner-m bg-cte-canvas p-xxs ring-[1px] ring-neutral-4";

/** A section's row: its mark, its name, its state when known, the way in. */
function PageLink({ page, summary }: { page: SettingsPage; summary?: string | undefined }) {
  return (
    <Link
      to="/settings/$page"
      params={{ page }}
      className="flex items-center gap-s corner-s p-s control-hover:bg-neutral-2 focus-ring"
    >
      <span
        aria-hidden
        className="flex size-[2rem] shrink-0 items-center justify-center corner-s bg-neutral-3 text-cte-text-muted"
      >
        {PAGES[page].icon}
      </span>
      <span className="min-w-0 flex-1 truncate font-medium">{PAGES[page].title()}</span>
      {summary === undefined ? null : (
        <span className="truncate text-body-s text-cte-text-muted">{summary}</span>
      )}
      <ChevronRightIcon aria-hidden className="shrink-0 text-cte-text-muted" />
    </Link>
  );
}

/** The pages a page leads to, at its end (Téo, 2026-12-02: links between related settings). */
const RELATED: Record<SettingsPage, readonly SettingsPage[]> = {
  general: ["privacy"],
  transcription: ["vocabulary", "listening"],
  vocabulary: ["transcription"],
  journal: ["agents", "transcription"],
  listening: ["privacy", "voices"],
  privacy: ["listening", "data"],
  voices: ["listening"],
  phone: ["privacy"],
  agents: ["journal", "privacy"],
  statistics: ["privacy"],
  data: ["privacy"],
  advanced: ["listening"],
};

const pageRoute = getRouteApi("/shell/settings/$page");

export function SettingsPageScreen() {
  const { page } = pageRoute.useParams();
  const { setting } = pageRoute.useSearch();
  const navigate = useNavigate();
  const section = PAGES[page];
  // ⌘F on a page: Settings' search, its field ready.
  useFindKey(() => void navigate({ to: "/settings", search: { q: "" } }));
  // Opened on a setting: it lights up, then the address forgets it (back does not light it again).
  useEffect(() => {
    if (setting === undefined) return;
    void landOnSetting(setting).then(() =>
      navigate({ to: "/settings/$page", params: { page }, search: {}, replace: true }),
    );
  }, [page, setting, navigate]);
  const summaries = useSummaries();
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
        <section aria-labelledby="settings-related" className="flex max-w-[40rem] flex-col gap-xs">
          <h2
            id="settings-related"
            className="font-body font-medium text-body-s text-cte-text-muted"
          >
            {m.settings_related()}
          </h2>
          <ul className={groupClassName}>
            {RELATED[page].map((other) => (
              <li key={other}>
                <PageLink page={other} summary={summaries[other]} />
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
