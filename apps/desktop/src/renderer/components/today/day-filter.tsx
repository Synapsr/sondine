import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { Popover, PopoverPopup, PopoverTrigger } from "@sondine/ui/components/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import {
  ChatIcon,
  CheckIcon,
  FilterIcon,
  KeyboardIcon,
  PhoneIcon,
  QuoteIcon,
  UsersIcon,
  VideoIcon,
} from "@sondine/ui/icon";
import type { ReactNode } from "react";
import { m } from "../../paraglide/messages.js";
import { popoverRowClassName } from "../shell/popover-parts";
import { NO_FILTER, type DayFilter, type DayKind } from "./today-view";

// The day's filter (Téo, 2026-12-02): a wide window in two columns, the
// kinds and the tags, several of each, for a quick pick; nothing chosen on a
// side keeps all of it. Its button names the filter while one is on;
// « Retirer le filtre » puts everything back. Kept while the screen is open.

/** Each kind with its mark and, under the pointer, what it holds. */
const KINDS: readonly {
  kind: DayKind;
  label: () => string;
  what: () => string;
  icon: ReactNode;
}[] = [
  {
    kind: "conversations",
    label: m.filter_conversations,
    what: m.filter_conversations_what,
    icon: <ChatIcon />,
  },
  { kind: "calls", label: m.filter_calls, what: m.filter_calls_what, icon: <PhoneIcon /> },
  {
    kind: "in_person",
    label: m.filter_in_person,
    what: m.filter_in_person_what,
    icon: <UsersIcon />,
  },
  { kind: "moments", label: m.filter_moments, what: m.filter_moments_what, icon: <QuoteIcon /> },
  { kind: "media", label: m.filter_media, what: m.filter_media_what, icon: <VideoIcon /> },
  {
    kind: "dictations",
    label: m.filter_dictations,
    what: m.filter_dictations_what,
    icon: <KeyboardIcon />,
  },
];

/** The filter's parts in words: the kinds, then the tags; empty when none is on. */
function filterParts(filter: DayFilter): string[] {
  return [
    ...KINDS.filter((entry) => filter.kinds.includes(entry.kind)).map((entry) => entry.label()),
    ...filter.tags.map((tag) => `#${tag}`),
  ];
}

function toggled<T>(list: readonly T[], value: T, on: boolean): T[] {
  return on ? [...list, value] : list.filter((each) => each !== value);
}

export function DayFilterMenu({
  filter,
  tags,
  onChange,
}: {
  filter: DayFilter;
  /** The day's tags, to choose from. */
  tags: readonly string[];
  onChange: (filter: DayFilter) => void;
}) {
  const parts = filterParts(filter);
  // The whole filter for screen readers; on the button, its first part and how many more,
  // so it never runs over the header (Téo, 2026-12-02).
  const name = parts.length === 0 ? null : parts.join(" · ");
  const [first] = parts;
  const short =
    first === undefined
      ? null
      : parts.length === 1
        ? first
        : m.filter_more({ first, count: parts.length - 1 });
  const label = m.filter_label();
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  variant={name === null ? "ghost" : "secondary"}
                  size={name === null ? "icon" : "default"}
                  aria-label={name === null ? label : `${label} : ${name}`}
                  className={name === null ? undefined : "max-w-[14rem]"}
                />
              }
            />
          }
        >
          <FilterIcon />
          {short === null ? null : <span className="min-w-0 truncate">{short}</span>}
        </TooltipTrigger>
        <TooltipPopup className="max-w-[20rem]">{name ?? label}</TooltipPopup>
      </Tooltip>
      <PopoverPopup align="end" className="w-[26rem] gap-xs p-xs">
        <div className="grid grid-cols-2 gap-xs">
          <FilterColumn title={m.filter_kind()}>
            {KINDS.map((entry) => (
              <FilterRow
                key={entry.kind}
                icon={entry.icon}
                what={entry.what()}
                checked={filter.kinds.includes(entry.kind)}
                onChange={(on) =>
                  onChange({ ...filter, kinds: toggled(filter.kinds, entry.kind, on) })
                }
              >
                {entry.label()}
              </FilterRow>
            ))}
          </FilterColumn>
          <FilterColumn title={m.filter_tags()}>
            {tags.length === 0 ? (
              <p className="px-xs py-xxs text-body-s text-cte-text-muted">{m.filter_no_tags()}</p>
            ) : (
              tags.map((tag) => (
                <FilterRow
                  key={tag}
                  checked={filter.tags.includes(tag)}
                  onChange={(on) => onChange({ ...filter, tags: toggled(filter.tags, tag, on) })}
                >
                  {tag}
                </FilterRow>
              ))
            )}
          </FilterColumn>
        </div>
        {name === null ? null : (
          <Button variant="ghost" className="self-start" onClick={() => onChange(NO_FILTER)}>
            {m.filter_clear()}
          </Button>
        )}
      </PopoverPopup>
    </Popover>
  );
}

export function FilterColumn({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className="flex min-w-0 flex-col">
      <p className="px-xs pt-xxs pb-xs font-medium text-body-xs text-cte-text-muted">{title}</p>
      {children}
    </div>
  );
}

/**
 * A choice of the filter: a kind's mark, its words, its check at the end;
 * what a kind holds, under the pointer.
 */
export function FilterRow({
  checked,
  onChange,
  icon,
  what,
  children,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  icon?: ReactNode;
  what?: string;
  children: string;
}) {
  const row = (
    <button
      type="button"
      aria-pressed={checked}
      onClick={() => onChange(!checked)}
      className={cn(popoverRowClassName, checked && "font-medium")}
    >
      {icon === undefined ? null : <span className="shrink-0 text-cte-text-muted">{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <CheckIcon className={cn("shrink-0", checked ? "opacity-100" : "opacity-0")} />
    </button>
  );
  if (what === undefined) return row;
  return (
    <Tooltip>
      <TooltipTrigger render={row} />
      <TooltipPopup side="left" className="max-w-[16rem]">
        {what}
      </TooltipPopup>
    </Tooltip>
  );
}
