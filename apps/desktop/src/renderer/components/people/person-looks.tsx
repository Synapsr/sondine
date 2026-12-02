import type { PersonLook } from "@sondine/api";
import { cn } from "@sondine/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { orpc } from "../../core/orpc";
import { personTint, voiceTint, type Voice, type VoiceTint } from "../../lib/voices";

// How people show (ADR 050): the colour and photo the user gave them, read
// once for everyone and shared by every name, avatar and highlighter.

const NO_LOOKS: ReadonlyMap<number, PersonLook> = new Map();

export function usePersonLooks(): ReadonlyMap<number, PersonLook> {
  const looks = useQuery(orpc.people.looks.queryOptions());
  return useMemo(
    () =>
      looks.data === undefined
        ? NO_LOOKS
        : new Map(looks.data.looks.map((look) => [look.personId, look] as const)),
    [looks.data],
  );
}

/** A voice's highlighter, in the colour the user chose for its person. */
export function useVoiceTint(voice: Voice): VoiceTint | null {
  const looks = usePersonLooks();
  return voiceTint(
    voice,
    voice.kind === "person" ? (looks.get(voice.personId)?.tint ?? null) : null,
  );
}

/** A person's highlighter, in the colour the user chose. */
export function usePersonTint(personId: number): VoiceTint {
  return personTint(personId, usePersonLooks().get(personId)?.tint ?? null);
}

/**
 * A round avatar: the person's photo, or their initial in their highlighter
 * (« ? » when nobody is known). `personId` null: a voice no one is named as.
 */
export function PersonAvatar({
  personId,
  name,
  tint,
  className,
}: {
  personId: number | null;
  name: string | null;
  /** Null: neutral, as the user's own voice and the unknown ones. */
  tint: VoiceTint | null;
  className?: string;
}) {
  const looks = usePersonLooks();
  const photo = personId === null ? null : (looks.get(personId)?.photo ?? null);
  return (
    <span
      aria-hidden
      className={cn(
        "@container inline-flex size-[1.75rem] shrink-0 items-center justify-center overflow-hidden corner-full",
        tint === null ? "bg-neutral-3 text-cte-text" : tint.avatar,
        "font-body font-medium",
        className,
      )}
    >
      {photo === null ? (
        // 42% of the avatar's width at any size, on one tight line (Téo, 2026-12-01).
        <span className="text-[length:42cqw] leading-none">
          {name === null ? "?" : name.trim().charAt(0).toLocaleUpperCase()}
        </span>
      ) : (
        <img src={photo} alt="" draggable={false} className="size-full object-cover" />
      )}
    </span>
  );
}
