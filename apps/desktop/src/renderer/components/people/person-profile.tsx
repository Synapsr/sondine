import type { PersonRef } from "@sondine/api";
import { cn } from "@sondine/ui";
import { useToastManager } from "@sondine/ui/components/toast";
import { CheckIcon, ImageIcon, LoaderIcon } from "@sondine/ui/icon";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type DragEvent } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { PERSON_TINTS, personTint, type VoiceTint } from "../../lib/voices";
import { m } from "../../paraglide/messages.js";
import { SettingsGroup, SettingsRow } from "../settings/settings-rows";
import { PersonAvatar, usePersonLooks } from "./person-looks";

// A person's profile (ADR 050) on their page: the photo is their avatar at its
// head (a click or an image dropped on it), the colour among the six
// highlighters and the user's words on them (which the journal and their
// agents read) are Settings' rows. Only the user writes it; ⌘Z takes a change back.

/** The photo's side, in pixels: small enough for the database, sharp at 2× in a 4rem avatar. */
const PHOTO_SIDE = 192;
/** Below core's limit (64 KiB of image), counted on the base64. */
const MAX_PHOTO_URL = 86_000;

/** The picked image, cropped to its middle square and made small, as a WebP `data:` URL. */
async function smallPhoto(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = PHOTO_SIDE;
  canvas.height = PHOTO_SIDE;
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("canvas");
  context.imageSmoothingQuality = "high";
  context.drawImage(
    bitmap,
    (bitmap.width - side) / 2,
    (bitmap.height - side) / 2,
    side,
    side,
    0,
    0,
    PHOTO_SIDE,
    PHOTO_SIDE,
  );
  bitmap.close();
  for (const quality of [0.86, 0.7, 0.5]) {
    const url = canvas.toDataURL("image/webp", quality);
    if (url.length <= MAX_PHOTO_URL) return url;
  }
  throw new Error("too large");
}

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
    set: (file: File) =>
      smallPhoto(file).then(
        (photo) => setPhoto.mutate({ personId, photo }),
        () => toasts.add({ title: m.person_photo_unreadable() }),
      ),
    remove: () => setPhoto.mutate({ personId, photo: null }),
  };
}

const PHOTO_ACCEPT = "image/jpeg,image/png,image/webp,image/gif";

/**
 * The person's avatar at the head of their page, as Contacts has it: a click
 * picks a photo, an image dropped on it becomes the photo.
 */
export function PersonPhotoButton({ person, tint }: { person: PersonRef; tint: VoiceTint | null }) {
  const photo = usePersonPhoto(person.id);
  const hasPhoto = usePersonLooks().get(person.id)?.photo != null;
  const file = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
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
          void photo.set(dropped);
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
              : cn(tint?.fill ?? "bg-neutral-3", "text-cte-text"),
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
          if (chosen !== undefined) void photo.set(chosen);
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
    // One column, as Settings' pages.
    <div className="max-w-[40rem]">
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
                      key={tint.fill}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      aria-label={m.person_color_option({ number: index + 1 })}
                      onClick={() =>
                        checked ? null : setProfile.mutate({ personId: person.id, tint: index + 1 })
                      }
                      className={cn(
                        "flex size-[1.75rem] items-center justify-center corner-full text-cte-text focus-ring",
                        "ring-[1px] ring-inset ring-black/5 dark:ring-white/10",
                        tint.fill,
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
    <SettingsRow label={m.person_description()} description={m.person_description_hint()}>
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
