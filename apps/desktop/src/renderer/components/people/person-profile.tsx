import type { PersonRef } from "@sondine/api";
import { cn } from "@sondine/ui";
import { useToastManager } from "@sondine/ui/components/toast";
import { Button } from "@sondine/ui/components/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import { CheckIcon, ImageIcon, InfoIcon, LoaderIcon } from "@sondine/ui/icon";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { typingIn } from "../episode/context-strip";
import { PhotoCrop } from "./photo-crop";
import { PERSON_TINTS, personTint, type VoiceTint } from "../../lib/voices";
import { m } from "../../paraglide/messages.js";
import { SettingsGroup, SettingsRow } from "../settings/settings-rows";
import { PersonAvatar, usePersonLooks } from "./person-looks";

// A person's profile (ADR 050) on their page: the photo is their avatar at its
// head (a click or an image dropped on it), the colour among the six
// highlighters and the user's words on them (which the journal and their
// agents read) are Settings' rows. Only the user writes it; ⌘Z takes a change back.

/** Sets or takes away a person's photo; an image that cannot be read says so. */
export function usePersonPhoto(personId: number) {
  const queryClient = useQueryClient();
  const toasts = useToastManager();
  const setPhoto = useMutation(
    orpc.people.setPhoto.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.people.key() }),
      onError: (error) => toasts.add({ title: errorMessage(error) }),
    }),
  );
  return {
    pending: setPhoto.isPending,
    /** A framed photo (photo-crop.tsx), as a WebP `data:` URL. */
    save: (photo: string) => setPhoto.mutate({ personId, photo }),
    unreadable: () => toasts.add({ title: m.person_photo_unreadable() }),
    remove: () => setPhoto.mutate({ personId, photo: null }),
  };
}

const PHOTO_ACCEPT = "image/jpeg,image/png,image/webp,image/gif";

/**
 * The person's avatar at the head of their page, as Contacts has it: a click
 * picks a photo, an image dropped on it or pasted on the page (⌘V, Téo
 * 2026-12-02) is framed in a round crop, then kept.
 */
export function PersonPhotoButton({ person, tint }: { person: PersonRef; tint: VoiceTint | null }) {
  const photo = usePersonPhoto(person.id);
  const hasPhoto = usePersonLooks().get(person.id)?.photo != null;
  const file = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [framing, setFraming] = useState<File | null>(null);
  // ⌘V anywhere on the page but a field: an image on the clipboard is framed.
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (typingIn(event.target)) return;
      const image = [...(event.clipboardData?.files ?? [])].find((each) =>
        each.type.startsWith("image/"),
      );
      if (image === undefined) return;
      event.preventDefault();
      setFraming(image);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);
  const imageIn = (event: DragEvent) =>
    [...event.dataTransfer.items].some(
      (item) => item.kind === "file" && item.type.startsWith("image/"),
    );
  return (
    <>
      <button
        type="button"
        aria-label={m.person_photo_pick_for({ name: person.name })}
        title={m.person_photo_hint()}
        disabled={photo.pending}
        onClick={() => file.current?.click()}
        onDragOver={(event) => {
          if (!imageIn(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          setOver(false);
          const dropped = [...event.dataTransfer.files].find((each) =>
            each.type.startsWith("image/"),
          );
          if (dropped === undefined) return;
          event.preventDefault();
          setFraming(dropped);
        }}
        // Flex, not inline: an inline avatar sits on the text's baseline and the
        // button grows below it, so the veil would not cover it exactly.
        className="group relative flex shrink-0 corner-full focus-ring"
      >
        <PersonAvatar
          personId={person.id}
          name={person.name}
          tint={tint}
          className="size-[3.5rem] text-body-l"
        />
        <span
          aria-hidden
          className={cn(
            "absolute inset-zero flex items-center justify-center corner-full",
            // Over a photo, a veil in the page's text colour; over an initial,
            // the avatar's own colour, so the icon takes its place.
            hasPhoto
              ? "bg-[color-mix(in_srgb,var(--neutral-10)_55%,transparent)] text-neutral-1"
              : tint === null
                ? "bg-neutral-3 text-cte-text"
                : tint.avatar,
            "opacity-0 transition-opacity duration-motion ease-motion motion-reduce:transition-none",
            "group-hover:opacity-100 group-focus-visible:opacity-100",
            (over || photo.pending) && "opacity-100",
          )}
        >
          {photo.pending ? (
            <LoaderIcon className="size-[1.25rem] animate-spin" />
          ) : (
            <ImageIcon className="size-[1.25rem]" />
          )}
        </span>
      </button>
      <input
        ref={file}
        type="file"
        accept={PHOTO_ACCEPT}
        className="hidden"
        onChange={(event) => {
          const chosen = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (chosen !== undefined) setFraming(chosen);
        }}
      />
      <PhotoCrop
        file={framing}
        onCancel={() => setFraming(null)}
        onUse={(framed) => {
          setFraming(null);
          photo.save(framed);
        }}
        onUnreadable={() => {
          setFraming(null);
          photo.unreadable();
        }}
      />
    </>
  );
}

/** Their colour and the user's words on them, as Settings' rows. */
export function PersonProfile({
  person,
  description,
}: {
  person: PersonRef;
  description: string | null;
}) {
  const queryClient = useQueryClient();
  const toasts = useToastManager();
  const look = usePersonLooks().get(person.id);
  const setProfile = useMutation(
    orpc.people.setProfile.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.people.key() }),
      onError: (error) => toasts.add({ title: errorMessage(error) }),
    }),
  );
  const current = personTint(person.id, look?.tint ?? null);
  return (
    // As wide as the conversations under it (Téo, 2026-12-02).
    <div>
      <SettingsGroup>
        {/* The user's own voice wears no highlighter: no colour to pick. */}
        {person.self ? null : (
          <SettingsRow
            label={m.person_color()}
            control={
              <span role="radiogroup" aria-label={m.person_color()} className="flex gap-xxs">
                {PERSON_TINTS.map((tint, index) => {
                  const checked = tint === current;
                  return (
                    <button
                      key={tint.avatar}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      aria-label={m.person_color_option({ number: index + 1 })}
                      onClick={() =>
                        checked ? null : setProfile.mutate({ personId: person.id, tint: index + 1 })
                      }
                      className={cn(
                        "flex size-[1.75rem] items-center justify-center corner-full focus-ring",
                        "ring-[1px] ring-inset ring-black/5 dark:ring-white/10",
                        tint.avatar,
                      )}
                    >
                      {checked ? <CheckIcon aria-hidden /> : null}
                    </button>
                  );
                })}
              </span>
            }
          />
        )}
        <Description
          // An undo or another window's change puts the words back in the field.
          key={`${person.id}:${description ?? ""}`}
          person={person}
          saved={description}
          onSave={(description) => setProfile.mutate({ personId: person.id, description })}
        />
      </SettingsGroup>
    </div>
  );
}

/** The user's words on them, kept when the field is left; agents and the journal read them. */
function Description({
  person,
  saved,
  onSave,
}: {
  person: PersonRef;
  saved: string | null;
  onSave: (description: string | null) => void;
}) {
  const [text, setText] = useState(saved ?? "");
  const save = () => {
    const next = text.trim() === "" ? null : text.trim();
    if (next !== saved) onSave(next);
  };
  return (
    <SettingsRow
      label={
        // Who reads it waits under a « ? » (Téo, 2026-12-02): the row keeps to its words.
        <span className="flex items-center gap-xxs">
          {m.person_description()}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-s"
                  aria-label={m.person_description_hint()}
                  className="text-cte-text-muted"
                />
              }
            >
              <InfoIcon />
            </TooltipTrigger>
            <TooltipPopup>{m.person_description_hint()}</TooltipPopup>
          </Tooltip>
        </span>
      }
    >
      <textarea
        data-edit-scope
        aria-label={m.person_description()}
        placeholder={
          person.self ? m.person_description_placeholder_self() : m.person_description_placeholder()
        }
        value={text}
        maxLength={500}
        rows={3}
        onChange={(event) => setText(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            save();
          }
        }}
        className={cn(
          "w-full min-w-0 resize-none corner-s bg-neutral-2 px-s py-xs",
          "font-body text-body-s text-cte-text placeholder:text-cte-text-muted",
          "outline-none ring-[1px] ring-transparent focus:ring-neutral-5",
        )}
      />
    </SettingsRow>
  );
}
