import type { EpisodeSummary } from "@sondine/api";
import { cn } from "@sondine/ui";
import { Link } from "@tanstack/react-router";
import { unconfirmed } from "../../lib/labels";
import { personTint } from "../../lib/voices";
import { m } from "../../paraglide/messages.js";
import { headingClassName } from "../journal/journal-block";
import { PersonAvatar, usePersonLooks } from "../people/person-looks";
import { dayPeople } from "./day-people-view";

// Whom the user spoke with that day, beside Today's thread (Téo, 2026-11-19):
// the people they named in the day's conversations and those Sondine recognized
// (« Marie* » when it only recognized her, ADR 030), the user left out, most
// conversations first. A click opens the person. Nothing when nobody is named.

const SHOWN = 6;

export function DayPeople({
  conversations,
  className,
}: {
  conversations: readonly EpisodeSummary[];
  className?: string;
}) {
  const people = dayPeople(conversations).slice(0, SHOWN);
  // Their photo, or their initial in their colour (ADR 050).
  const looks = usePersonLooks();
  if (people.length === 0) return null;
  return (
    <section aria-labelledby="day-people" className={cn("flex-col gap-xs", className)}>
      <h2 id="day-people" className={headingClassName}>
        {m.today_people()}
      </h2>
      <ul className="-mx-xs flex flex-col gap-xxs">
        {people.map(({ person, count, named }) => (
          <li key={person.id}>
            <Link
              to="/people/$personId"
              params={{ personId: String(person.id) }}
              className="flex items-center gap-s corner-s px-xs py-xs control-hover:bg-neutral-3 focus-ring"
            >
              <PersonAvatar
                personId={person.id}
                name={person.name}
                tint={personTint(person.id, looks.get(person.id)?.tint ?? null)}
              />
              <span className="min-w-0 flex-1 truncate">
                {named ? person.name : unconfirmed(person.name)}
              </span>
              <span className="shrink-0 text-body-xs tabular-nums text-cte-text-muted">
                {m.today_people_conversations({ count })}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
