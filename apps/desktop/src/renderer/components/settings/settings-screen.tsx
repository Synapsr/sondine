import { TracesSwitch } from "./traces-switch";
import { cn, resetSeen } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { ScrollFade } from "@sondine/ui/components/scroll-fade";
import {
  BookOpenIcon,
  ChatIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChipIcon,
  ClockIcon,
  FolderIcon,
  InfoIcon,
  KeyboardIcon,
  MicrophoneIcon,
  PenIcon,
  PhoneIcon,
  ShieldIcon,
  SlidersIcon,
  SparkleIcon,
  UsersIcon,
  WaveformIcon,
  BookOpenOutlineIcon,
  ChatOutlineIcon,
  ChipOutlineIcon,
  ClockOutlineIcon,
  CommandIcon,
  CommandOutlineIcon,
  CreditCardIcon,
  CreditCardOutlineIcon,
  FolderOutlineIcon,
  KeyboardOutlineIcon,
  MicrophoneOutlineIcon,
  PenOutlineIcon,
  PhoneOutlineIcon,
  ShieldOutlineIcon,
  SlidersOutlineIcon,
  UsersOutlineIcon,
  WaveformOutlineIcon,
} from "@sondine/ui/icon";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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
import { ChatSection, SortAgainSection } from "./chat-section";
import { CloudSection } from "./cloud-section";
import { useCompute } from "./compute-section";
import { TranscriptionSettings } from "./transcription-settings";
import { DiagnosticSection } from "./diagnostic-section";
import { DataSection } from "./data-section";
import { DictateSection } from "./dictate-section";
import { DictationSection } from "./dictation-section";
import { DictationVoiceSwitch } from "./dictation-voice-switch";
import { JournalSection } from "./journal-section";
import { LiveTextSection } from "./live-text-section";
import { AnnotationSection } from "./annotation-section";
import { ANNOTATION_SHOWN } from "../../../shared/annotation";
import { LoginItemRow } from "./login-item-row";
import { SettingsFindField, SettingsFound, useFindKey, useSettingsFind } from "./settings-find";
import { useSummaries } from "./settings-glance";
import { PAGE_WORDS, SETTINGS } from "./settings-index";
import { landOnSetting } from "./settings-landing";
import {
  InfoLabel,
  InfoTip,
  SettingAnchor,
  SettingsGroup,
  SettingsRow,
  SectionTitle,
} from "./settings-rows";
import { NotchSwitch } from "./notch-switch";
import { PhoneSection } from "./phone-section";
import { ShortcutsSection } from "./shortcuts-section";
import { PrivacySection, RetentionRow, RetentionSection } from "./privacy-section";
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
// « iPhone » (ADR 008). « IA »: the user's Claude answering in « Demander »
// and writing the journal, its models (ADR 027, ADR 063). « Agents »: the
// apps that read Sondine (ADR 011). « Statistiques ». « Données »: a whole
// backup and its restore (ADR 048). « Avancé »: capture health, as the
// Status screen showed it.

interface Page {
  readonly id: SettingsPage;
  readonly icon: ReactNode;
  /** The same mark in outline, for the sidebar (Téo, 2026-12-02: lighter in a column). */
  readonly line: ReactNode;
  readonly title: () => string;
  readonly content: () => ReactNode;
  /** A page opened from another's row: the way back, and the sidebar marks the other. */
  readonly parent?: SettingsPage;
}

/** On Transcription, while the Cloud transcribes: the way to its plan (ADR 047). */
function SubscriptionLink() {
  const compute = useCompute();
  // A card of its own, so it is seen, without a second sky under the Cloud's
  // (Téo, 2026-12-02).
  // Only while the Cloud transcribes: on this Mac or your machine, nothing to manage here
  // (Téo, 2026-12-02); the plan stays in Settings ▸ Abonnement.
  return compute.data?.beta.joined === true && compute.data.destination === "beta" ? (
    <Link
      to="/settings/$page"
      params={{ page: "subscription" }}
      className="flex items-center gap-s corner-m p-m ring-[1px] ring-neutral-4 control-hover:bg-neutral-2 focus-ring"
    >
      <span
        aria-hidden
        className="flex size-[2rem] shrink-0 items-center justify-center corner-s bg-neutral-3 text-cte-text-muted"
      >
        <CreditCardIcon />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-xxs">
        <span className="font-medium">{m.settings_subscription_title()}</span>
        <span className="text-body-s text-cte-text-muted">{m.settings_subscription_line()}</span>
      </span>
      <ChevronRightIcon aria-hidden className="shrink-0 text-cte-text-muted" />
    </Link>
  ) : null;
}

/**
 * Settings ▸ Abonnement (Téo, 2026-12-02): the Cloud's plan and its billing,
 * a page of their own; without a place, the way to the Cloud.
 */
function SubscriptionPage() {
  const compute = useCompute();
  if (compute.data === undefined) return null;
  if (compute.data.beta.joined) return <CloudSection />;
  return (
    <div className="flex flex-col items-start gap-s">
      <p className="text-cte-text-muted">{m.settings_subscription_none()}</p>
      <Button
        variant="secondary"
        nativeButton={false}
        render={
          <Link
            to="/settings/$page"
            params={{ page: "transcription" }}
            search={{ setting: "where" }}
          />
        }
      >
        {m.settings_subscription_discover()}
      </Button>
    </div>
  );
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
    line: <SlidersOutlineIcon />,
    title: () => m.settings_tab_general(),
    content: () => (
      <>
        <SettingsGroup>
          <SettingsRow anchor="language" label={m.language_label()} control={<LanguageSwitch />} />
          <SettingsRow anchor="theme" label={m.theme_label()} control={<ThemeSwitch />} />
          <TracesSwitch />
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
            label={
              <InfoLabel info={m.settings_welcome_again_hint()}>
                {m.settings_welcome_again()}
              </InfoLabel>
            }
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
  shortcuts: {
    id: "shortcuts",
    icon: <CommandIcon />,
    line: <CommandOutlineIcon />,
    title: () => m.settings_shortcuts_title(),
    content: () => <ShortcutsSection />,
  },
  transcription: {
    id: "transcription",
    icon: <WaveformIcon />,
    line: <WaveformOutlineIcon />,
    title: () => m.settings_transcription_title(),
    content: () => (
      <>
        <SettingAnchor id="where">
          <TranscriptionSettings
            part={(title, body, hint) => (
              <Part title={title} hint={hint}>
                {body}
              </Part>
            )}
          />
        </SettingAnchor>
        <SubscriptionLink />
      </>
    ),
  },
  subscription: {
    id: "subscription",
    icon: <CreditCardIcon />,
    line: <CreditCardOutlineIcon />,
    title: () => m.settings_subscription_title(),
    content: () => (
      <SettingAnchor id="subscription">
        <SubscriptionPage />
      </SettingAnchor>
    ),
  },
  vocabulary: {
    id: "vocabulary",
    icon: <PenIcon />,
    line: <PenOutlineIcon />,
    title: () => m.settings_vocabulary_title(),
    content: () => (
      <SettingAnchor id="vocabulary">
        <VocabularySection />
      </SettingAnchor>
    ),
  },
  dictation: {
    id: "dictation",
    icon: <KeyboardIcon />,
    line: <KeyboardOutlineIcon />,
    title: () => m.settings_dictate_title(),
    content: () => (
      <SettingAnchor id="dictate">
        <DictateSection />
      </SettingAnchor>
    ),
  },
  journal: {
    id: "journal",
    icon: <BookOpenIcon />,
    line: <BookOpenOutlineIcon />,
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
    line: <MicrophoneOutlineIcon />,
    title: () => m.settings_listening_title(),
    content: () => (
      <SettingsGroup>
        <SettingAnchor id="call-offers">
          <CallOffersSection />
        </SettingAnchor>
        <SettingAnchor id="live">
          <LiveTextSection />
        </SettingAnchor>
        {ANNOTATION_SHOWN ? (
          <SettingAnchor id="annotation">
            <AnnotationSection />
          </SettingAnchor>
        ) : null}
      </SettingsGroup>
    ),
  },
  privacy: {
    id: "privacy",
    icon: <ShieldIcon />,
    line: <ShieldOutlineIcon />,
    title: () => m.settings_privacy_title(),
    content: () => (
      // The zones and how long, then what Sondine takes from dictations and
      // browsers, then the anonymous report (Téo, 2026-12-02: less, in order).
      <>
        <PrivacySection />
        <SettingAnchor id="dictation-apps">
          <Part
            title={m.settings_dictation_title()}
            hint={<InfoTip info={m.settings_dictation_detail()} />}
          >
            <DictationSection />
          </Part>
        </SettingAnchor>
        <SettingAnchor id="browser">
          <Part title={m.settings_browser_title()}>
            <BrowserSection />
          </Part>
        </SettingAnchor>
        <SettingAnchor id="usage">
          {/* A title as its neighbours', its link at the right (Téo, 2026-12-02). */}
          <SettingsGroup title={m.usage_title()}>
            <UsageSection />
          </SettingsGroup>
        </SettingAnchor>
        <RetentionRow />
      </>
    ),
  },
  retention: {
    id: "retention",
    icon: <ShieldIcon />,
    line: <ShieldOutlineIcon />,
    title: () => m.settings_privacy_retention(),
    parent: "privacy",
    content: () => <RetentionSection />,
  },
  voices: {
    id: "voices",
    icon: <UsersIcon />,
    line: <UsersOutlineIcon />,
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
    line: <PhoneOutlineIcon />,
    title: () => m.settings_phone_title(),
    content: () => (
      <SettingAnchor id="phone">
        <PhoneSection />
      </SettingAnchor>
    ),
  },
  ai: {
    id: "ai",
    // No outline sparkle in the committed subset (ADR 009): the filled mark in the column too.
    icon: <SparkleIcon />,
    line: <SparkleIcon />,
    title: () => m.ai_title(),
    content: () => (
      <>
        {/* Claude working for Sondine, here only (ADR 063), and the rare « Sort again » last. */}
        <SettingAnchor id="chat">
          <ChatSection />
        </SettingAnchor>
        <SortAgainSection />
      </>
    ),
  },
  agents: {
    id: "agents",
    icon: <ChatIcon />,
    line: <ChatOutlineIcon />,
    title: () => m.agents_title(),
    content: () => (
      // The apps that read Sondine from outside (ADR 011); Claude for Sondine is on IA.
      <SettingAnchor id="agents">
        <AgentsSection />
      </SettingAnchor>
    ),
  },
  statistics: {
    id: "statistics",
    icon: <ClockIcon />,
    line: <ClockOutlineIcon />,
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
    line: <FolderOutlineIcon />,
    title: () => m.settings_data_title(),
    content: () => <DataSection />,
  },
  advanced: {
    id: "advanced",
    icon: <ChipIcon />,
    line: <ChipOutlineIcon />,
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

// In the order Sondine works (Téo, 2026-12-02: the main first, the least used
// last): the app itself; what it hears and keeps, and how it writes it; what
// it makes of it; where else it goes; then the data, and what is looked at
// when something is wrong.
const GROUPS: readonly (readonly SettingsPage[])[] = [
  ["general", "shortcuts"],
  ["listening", "privacy", "transcription", "vocabulary"],
  ["voices", "journal", "dictation"],
  ["phone", "ai", "agents"],
  ["subscription"],
  ["data", "statistics", "advanced"],
];

/** A titled part of a section's page. */
function Part({
  title,
  hint,
  children,
}: {
  title: string;
  /** Help behind a click, beside the title (settings-hints.tsx). */
  hint?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-s">
      {/* As a settings group's title (settings-rows.tsx). */}
      <SectionTitle id={id} title={title} hint={hint} />
      {children}
    </section>
  );
}

const pageTitle = (page: SettingsPage) => PAGES[page].title();
const pageIcon = (page: SettingsPage) => PAGES[page].icon;

/** Wide enough for the sections beside the page: a column of 15rem, a gap, the page's 40rem. */
const SIDEBAR_FROM_PX = 912;

/** Whether the element is at least `px` wide, following its resizes (the agent panel narrows it). */
function useWiderThan(px: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) setWide(entry.contentRect.width >= px);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [px]);
  return [ref, wide] as const;
}

/**
 * The height the screen's scroller shows, less its padding above and below:
 * the two panes fit in it, so the screen itself never scrolls (Téo,
 * 2026-12-02: one scroll moved both, and a page's scrollbar shifted the rest).
 */
function useScreenHeight() {
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const main = document.getElementById("main");
    if (main === null) return;
    const measure = () => {
      const style = getComputedStyle(main);
      setHeight(main.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    return () => observer.disconnect();
  }, []);
  return height;
}

/** Where each page was scrolled to, for the way back (Téo, 2026-12-02). */
const scrolledTo = new Map<SettingsPage, number>();

/**
 * A page opens where it was left: after a link to another setting and back,
 * the page is where the user was. The page's pane scrolls while the window
 * is wide, the screen otherwise. `aside`: a search or a setting to light
 * takes the scroll over, and nothing is kept or put back.
 */
function useScrollKept(page: SettingsPage | null, wide: boolean, aside: boolean) {
  // Put back only on arriving from another page: a setting lit on this one stays in view.
  const shown = useRef<SettingsPage | null>(null);
  useLayoutEffect(() => {
    const scroller = wide
      ? document.querySelector<HTMLElement>("[data-settings-pane]")
      : document.getElementById("main");
    if (scroller === null || page === null) return;
    if (aside) {
      // A setting to light, or a search: they place the page; it counts as arrived.
      shown.current = page;
      return;
    }
    if (shown.current !== page) scroller.scrollTop = scrolledTo.get(page) ?? 0;
    shown.current = page;
    const keep = () => scrolledTo.set(page, scroller.scrollTop);
    scroller.addEventListener("scroll", keep, { passive: true });
    return () => scroller.removeEventListener("scroll", keep);
  }, [page, wide, aside]);
}

/**
 * Settings, at `/settings` or on a section (Téo, 2026-12-02): wide, the
 * sections in a column on the left and the section on the right, `/settings`
 * showing Général; narrow, the sections as rows with their state, each
 * opening its page. The search is always there (⌘F): while it holds words,
 * the settings found take the page's place.
 */
function SettingsView({ page, setting }: { page: SettingsPage | null; setting?: string }) {
  const [ref, wide] = useWiderThan(SIDEBAR_FROM_PX);
  const screenHeight = useScreenHeight();
  const find = useSettingsFind(pageTitle, `${page}/${setting}`);
  const field = useRef<HTMLInputElement>(null);
  useFindKey(() => {
    field.current?.focus();
    field.current?.select();
  });
  const notice = useLanding(page, setting);
  const finding = find.query.trim().length >= 2;
  const shown: SettingsPage | null = page ?? (wide ? "general" : null);
  useScrollKept(shown, wide, finding || setting !== undefined);
  const searchField = (
    <SettingsFindField
      query={find.query}
      onQuery={find.setQuery}
      onKeyDown={find.onKeyDown}
      inputRef={field}
      className={wide ? "w-full" : undefined}
    />
  );
  const found = (
    <SettingsFound
      query={find.query}
      found={find.found}
      active={find.active}
      onActive={find.setActive}
      pageTitle={pageTitle}
      pageIcon={pageIcon}
    />
  );
  const title = shown === null ? m.nav_settings() : PAGES[shown].title();
  const parent = shown === null ? undefined : PAGES[shown].parent;
  const heading = (
    <div className="flex min-w-0 items-center gap-xs">
      {parent === undefined ? null : (
        <Button
          variant="ghost"
          size="icon"
          aria-label={m.settings_back_to({ page: PAGES[parent].title() })}
          nativeButton={false}
          render={<Link to="/settings/$page" params={{ page: parent }} />}
        >
          <ChevronLeftIcon />
        </Button>
      )}
      <h1 className={titleClassName}>{title}</h1>
    </div>
  );
  const body = finding ? (
    <div className="flex w-full max-w-[40rem] flex-col">{found}</div>
  ) : shown === null ? (
    <SectionRows />
  ) : (
    // One column for every page (Téo, 2026-11-29): rows, cards and models end on one edge;
    // the statistics' charts keep the page's width.
    <div
      className={cn("flex w-full flex-col gap-xl", shown === "statistics" ? null : "max-w-[40rem]")}
    >
      {notice === null ? null : (
        <p
          role="status"
          className="flex items-start gap-xs corner-m bg-neutral-2 px-s py-xs text-body-s text-cte-text-muted"
        >
          <InfoIcon aria-hidden className="mt-[0.15em] shrink-0" />
          {notice}
        </p>
      )}
      {PAGES[shown].content()}
    </div>
  );
  return (
    <div ref={ref} className="w-full">
      {wide ? (
        // Two panes, as the Mac's own settings (Téo, 2026-12-02): the search and the
        // section's title on one row, aligned; under them the sections and the page,
        // each scrolling on its own with faded edges, so nothing shifts from one
        // section to the next.
        <div
          className="mx-auto grid w-full max-w-[70rem] grid-cols-[15rem_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] gap-x-xxl gap-y-m"
          style={screenHeight === null ? undefined : { height: screenHeight }}
        >
          <div className="self-center">{searchField}</div>
          {heading}
          <ScrollFade className="-mx-xxs px-xxs py-xxs">
            <SectionNav
              current={finding || shown === null ? null : (PAGES[shown].parent ?? shown)}
            />
          </ScrollFade>
          <ScrollFade
            data-settings-pane=""
            // Room on the sides, so a button's ring or shadow is never cut (Téo, 2026-12-02).
            className="-mx-xs px-xs py-xxs [scrollbar-gutter:stable]"
          >
            {body}
          </ScrollFade>
        </div>
      ) : (
        <div className={screenClassName}>
          {/* The search beside the title (Téo, 2026-12-02): there when needed, not in the way. */}
          <div className={headerClassName}>
            {heading}
            {searchField}
          </div>
          {body}
        </div>
      )}
    </div>
  );
}

/**
 * Opened on a setting: it lights up, then the address forgets it (back does
 * not light it again). A setting not shown until another is on leads to that
 * one, with a line saying so (`requires`); nothing is turned on. Leaving the
 * page stops the search, so it never brings the person back.
 */
function useLanding(page: SettingsPage | null, setting: string | undefined): string | null {
  const navigate = useNavigate();
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => setNotice(null), [page]);
  useEffect(() => {
    if (page === null || setting === undefined) return;
    setNotice(null);
    const requires = SETTINGS.find((entry) => entry.id === setting)?.requires;
    const stop = new AbortController();
    void landOnSetting(setting, { orElse: requires?.id, signal: stop.signal }).then((lit) => {
      if (stop.signal.aborted) return;
      if (lit !== null && lit !== setting && requires !== undefined) setNotice(requires.line());
      void navigate({ to: "/settings/$page", params: { page }, search: {}, replace: true });
    });
    return () => stop.abort();
  }, [page, setting, navigate]);
  return notice;
}

/** The sections as rows, with their state: Settings' home while the window is narrow. */
function SectionRows() {
  const summaries = useSummaries();
  return (
    <nav aria-label={m.nav_settings()} className="flex w-full max-w-[40rem] flex-col gap-m">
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
  );
}

/** The sections in a column, the one shown marked: Settings' sidebar while the window is wide. */
function SectionNav({ current }: { current: SettingsPage | null }) {
  return (
    // A hairline between two groups, as between the page's rows (Téo, 2026-12-02).
    <nav
      aria-label={m.nav_settings()}
      className="flex flex-col [&>*+*]:mt-xs [&>*+*]:border-t [&>*+*]:border-neutral-3 [&>*+*]:pt-xs"
    >
      {GROUPS.map((group) => (
        // Apart, so a row under the pointer never touches the next (Téo, 2026-12-02).
        <ul key={group.join()} className="flex flex-col gap-xxs">
          {group.map((id) => (
            <li key={id}>
              <Link
                to="/settings/$page"
                params={{ page: id }}
                aria-current={id === current ? "page" : undefined}
                className={cn(
                  // A shade lighter than the page's text; the section shown in full (Téo, 2026-12-02).
                  "flex items-center gap-s corner-s px-s py-xs text-body-m text-neutral-9 control-hover:bg-neutral-2 focus-ring",
                  id === current &&
                    "bg-neutral-3 font-medium text-cte-text control-hover:bg-neutral-3",
                )}
              >
                <span
                  aria-hidden
                  className="flex shrink-0 text-cte-text-muted [&_svg_*]:[stroke-width:1.2]"
                >
                  {PAGES[id].line}
                </span>
                <span className="min-w-0 flex-1 truncate">{PAGES[id].title()}</span>
              </Link>
            </li>
          ))}
        </ul>
      ))}
    </nav>
  );
}

export function SettingsScreen() {
  return <SettingsView page={null} />;
}

const groupClassName = "flex flex-col corner-m bg-cte-canvas p-xxs ring-[1px] ring-neutral-4";
/** The title and the search, on one row as wide as the rows below. */
const headerClassName = "flex w-full max-w-[40rem] flex-wrap items-center justify-between gap-m";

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

const pageRoute = getRouteApi("/shell/settings/$page");

export function SettingsPageScreen() {
  const { page } = pageRoute.useParams();
  const { setting } = pageRoute.useSearch();
  return setting === undefined ? (
    <SettingsView page={page} />
  ) : (
    <SettingsView page={page} setting={setting} />
  );
}
