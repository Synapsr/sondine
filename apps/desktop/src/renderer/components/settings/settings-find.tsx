import { cn } from "@sondine/ui";
import { Kbd } from "@sondine/ui/components/kbd";
import { ChevronRightIcon, SearchIcon, XIcon } from "@sondine/ui/icon";
import { useNavigate } from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { SettingsPage } from "../../routes/search-params";
import { m } from "../../paraglide/messages.js";
import { findSettings, fold, type SettingFound } from "./settings-index";

// Settings' search (Téo, 2026-12-02): one field above the sections, ⌘F from
// anywhere in Settings. While it holds words, the sections give way to the
// settings found, each under its page's name; ↑ ↓ choose, ↩ opens the page
// on the setting, which lights up (settings-landing.ts). Only the settings'
// own words are searched, on this Mac.

/** ⌘F, while Settings is open: `onFind` runs, the window's own find does not. */
export function useFindKey(onFind: () => void) {
  const latest = useRef(onFind);
  latest.current = onFind;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "f") return;
      event.preventDefault();
      latest.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

export function SettingsFindField({
  query,
  onQuery,
  onKeyDown,
  inputRef,
  className,
}: {
  className?: string | undefined;
  query: string;
  onQuery: (query: string) => void;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  return (
    <label
      className={cn(
        "flex w-[15rem] max-w-full items-center gap-xs corner-s bg-cte-canvas px-xs py-xxs text-body-s ring-[1px] ring-neutral-4 focus-within:ring-neutral-6",
        className,
      )}
    >
      <SearchIcon aria-hidden className="shrink-0 text-cte-text-muted" />
      <input
        ref={inputRef}
        type="search"
        role="combobox"
        aria-expanded={query.trim().length >= 2}
        aria-controls="settings-found"
        aria-label={m.settings_search()}
        placeholder={m.settings_search()}
        value={query}
        maxLength={80}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={onKeyDown}
        className="min-w-0 flex-1 bg-transparent py-xxs text-cte-text outline-none placeholder:text-cte-text-muted [&::-webkit-search-cancel-button]:hidden"
      />
      {query === "" ? (
        <Kbd aria-hidden>⌘F</Kbd>
      ) : (
        <button
          type="button"
          aria-label={m.search_clear()}
          onClick={() => {
            onQuery("");
            inputRef.current?.focus();
          }}
          className="flex shrink-0 items-center justify-center corner-full p-xxs text-cte-text-muted control-hover:bg-neutral-3 focus-ring"
        >
          <XIcon />
        </button>
      )}
    </label>
  );
}

/** The settings a query finds, as Settings' rows: the page's mark, the setting, its page. */
export function SettingsFound({
  query,
  found,
  active,
  onActive,
  pageTitle,
  pageIcon,
}: {
  query: string;
  found: readonly SettingFound[];
  active: number;
  onActive: (index: number) => void;
  pageTitle: (page: SettingsPage) => string;
  pageIcon: (page: SettingsPage) => ReactNode;
}) {
  if (found.length === 0) {
    return (
      <div className="flex flex-col items-center gap-xxs corner-m bg-neutral-2 px-l py-xl text-center">
        <p className="font-medium">{m.settings_search_none({ query: query.trim() })}</p>
        <p className="text-body-s text-cte-text-muted">{m.settings_search_none_line()}</p>
      </div>
    );
  }
  return (
    <ul
      id="settings-found"
      role="listbox"
      aria-label={m.settings_search()}
      className="flex flex-col corner-m bg-cte-canvas p-xxs ring-[1px] ring-neutral-4"
    >
      {found.map(({ entry, by }, index) => (
        <li key={entry.id} role="option" aria-selected={index === active}>
          <FoundLink
            page={entry.page}
            setting={entry.id}
            active={index === active}
            onPointerEnter={() => onActive(index)}
          >
            <span
              aria-hidden
              className="flex size-[2rem] shrink-0 items-center justify-center corner-s bg-neutral-3 text-cte-text-muted"
            >
              {pageIcon(entry.page)}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-medium">
                <Marked text={entry.label()} query={query} />
              </span>
              <span className="truncate text-body-s text-cte-text-muted">
                {pageTitle(entry.page)}
                {by === null ? null : ` · ${by}`}
              </span>
            </span>
            <ChevronRightIcon aria-hidden className="shrink-0 text-cte-text-muted" />
          </FoundLink>
        </li>
      ))}
    </ul>
  );
}

function FoundLink({
  page,
  setting,
  active,
  onPointerEnter,
  children,
}: {
  page: SettingsPage;
  setting: string;
  active: boolean;
  onPointerEnter: () => void;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      tabIndex={-1}
      onPointerEnter={onPointerEnter}
      onClick={() =>
        void navigate({ to: "/settings/$page", params: { page }, search: { setting } })
      }
      className={cn(
        "flex w-full items-center gap-s corner-s p-s text-start focus-ring",
        active && "bg-neutral-2",
      )}
    >
      {children}
    </button>
  );
}

/** The words of the query in a setting's name, under the highlighter. */
function Marked({ text, query }: { text: string; query: string }) {
  const range = matchRange(text, query);
  if (range === null) return text;
  return (
    <>
      {text.slice(0, range.start)}
      <mark className="marker text-cte-text">{text.slice(range.start, range.end)}</mark>
      {text.slice(range.end)}
    </>
  );
}

/** Where the query's first word starts a word of `text`, by folded letters. */
export function matchRange(text: string, query: string): { start: number; end: number } | null {
  const [first] = fold(query).split(" ");
  if (first === undefined || first === "") return null;
  // Folding keeps one letter per letter here (accents drop, apostrophes become spaces).
  const folded = text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[’'`\-–—_.,;:!?()«»"]/gu, " ")
    .toLocaleLowerCase();
  if (folded.length !== text.length) return null;
  let at = folded.indexOf(first);
  while (at > 0 && folded[at - 1] !== " ") at = folded.indexOf(first, at + 1);
  return at < 0 ? null : { start: at, end: at + first.length };
}

/**
 * Settings' search: its words, the settings found, the one chosen by the keys.
 * Its words go when `at` changes (another section, a setting opened): the
 * search has done its work. `setQuery` keeps its identity from one render to
 * the next.
 */
export function useSettingsFind(pageTitle: (page: SettingsPage) => string, at: string) {
  const [query, setQueryState] = useState("");
  const [active, setActive] = useState(0);
  const found = findSettings(query, pageTitle);
  const navigate = useNavigate();
  const setQuery = useCallback((next: string) => {
    setQueryState(next);
    setActive(0);
  }, []);
  useEffect(() => setQuery(""), [at, setQuery]);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((at) => (found.length === 0 ? 0 : (at + step + found.length) % found.length));
    } else if (event.key === "Enter") {
      const chosen = found[Math.min(active, found.length - 1)];
      if (chosen === undefined) return;
      event.preventDefault();
      void navigate({
        to: "/settings/$page",
        params: { page: chosen.entry.page },
        search: { setting: chosen.entry.id },
      });
    } else if (event.key === "Escape" && query !== "") {
      event.preventDefault();
      setQuery("");
    }
  };
  return {
    query,
    setQuery,
    found,
    active: Math.min(active, Math.max(0, found.length - 1)),
    setActive,
    onKeyDown,
  };
}
