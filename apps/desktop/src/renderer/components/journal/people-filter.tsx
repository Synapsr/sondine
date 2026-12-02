import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { Popover, PopoverPopup, PopoverTrigger } from "@sondine/ui/components/popover";
import { CheckIcon, ChevronDownIcon } from "@sondine/ui/icon";
import { useQuery } from "@tanstack/react-query";
import { orpc } from "../../core/orpc";
import { personTint } from "../../lib/voices";
import { m } from "../../paraglide/messages.js";
import { PersonAvatar, usePersonLooks } from "../people/person-looks";
import { popoverRowClassName } from "../shell/popover-parts";
import { SELF_KEY } from "./journal-view";

// Whom the Commitments page keeps (Téo, 2026-12-02): several people at once,
// the user among them, each with their face; a commitment stays when it
// names any of them. The button shows the faces chosen.

/** How a person reads in the filter: « Moi », or their name. */
const label = (key: string) => (key === SELF_KEY ? m.voice_self() : key);

/** Faces shown on the button before « +N ». */
const FACES = 3;

export function PeopleFilter({
  keys,
  chosen,
  onChange,
}: {
  /** The people the list names: `SELF_KEY` and names. */
  keys: readonly string[];
  chosen: readonly string[];
  onChange: (chosen: string[]) => void;
}) {
  const people = useQuery(orpc.people.list.queryOptions());
  const looks = usePersonLooks();
  const self = people.data?.people.find((summary) => summary.person.self)?.person ?? null;
  const byName = new Map(
    (people.data?.people ?? []).map((summary) => [summary.person.name, summary.person]),
  );
  const face = (key: string, className?: string) => {
    const person = key === SELF_KEY ? self : (byName.get(key) ?? null);
    return (
      <PersonAvatar
        personId={person?.id ?? null}
        name={key === SELF_KEY ? (self?.name ?? m.voice_self()) : key}
        tint={
          person === null || person.self
            ? null
            : personTint(person.id, looks.get(person.id)?.tint ?? null)
        }
        {...(className === undefined ? {} : { className })}
      />
    );
  };
  const ordered = [
    ...(keys.includes(SELF_KEY) ? [SELF_KEY] : []),
    ...keys.filter((key) => key !== SELF_KEY).toSorted((a, b) => a.localeCompare(b)),
  ];
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button variant={chosen.length === 0 ? "outline" : "secondary"} className="ms-auto" />
        }
      >
        {chosen.length === 0 ? (
          m.commitments_everyone()
        ) : (
          <>
            <span className="flex -space-x-xs">
              {chosen.slice(0, FACES).map((key) => (
                <span key={key} className="corner-full ring-[2px] ring-cte-canvas">
                  {face(key, "size-[1.5rem] text-body-xs")}
                </span>
              ))}
            </span>
            <span className="max-w-[10rem] truncate">
              {chosen.length === 1
                ? label(chosen[0] ?? "")
                : m.filter_more({ first: label(chosen[0] ?? ""), count: chosen.length - 1 })}
            </span>
          </>
        )}
        <ChevronDownIcon />
      </PopoverTrigger>
      <PopoverPopup align="end" className="w-[16rem] gap-xxs p-xxs">
        <button
          type="button"
          aria-pressed={chosen.length === 0}
          onClick={() => onChange([])}
          className={popoverRowClassName}
        >
          <span className="min-w-0 flex-1 truncate">{m.commitments_everyone()}</span>
          <CheckIcon className={cn("shrink-0", chosen.length === 0 ? "" : "opacity-0")} />
        </button>
        {ordered.map((key) => {
          const on = chosen.includes(key);
          return (
            <button
              key={key}
              type="button"
              aria-pressed={on}
              onClick={() =>
                onChange(on ? chosen.filter((each) => each !== key) : [...chosen, key])
              }
              className={popoverRowClassName}
            >
              {face(key, "size-[1.5rem] text-body-xs")}
              <span className="min-w-0 flex-1 truncate">{label(key)}</span>
              <CheckIcon className={cn("shrink-0", on ? "" : "opacity-0")} />
            </button>
          );
        })}
      </PopoverPopup>
    </Popover>
  );
}
