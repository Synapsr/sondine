import type { PersonRef } from "@sondine/api";
import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { useToastManager } from "@sondine/ui/components/toast";
import { CheckIcon } from "@sondine/ui/icon";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { PERSON_TINTS, personTint } from "../../lib/voices";
import { m } from "../../paraglide/messages.js";
import { SettingsGroup, SettingsRow } from "../settings/settings-rows";
import { usePersonLooks } from "./person-looks";

// A person's profile (ADR 050), on their page as Settings' rows: a photo, a
// colour among the six highlighters, and the user's words on them, which the
// journal and their agents read. Only the user writes it; ⌘Z takes a change back.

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

export function PersonProfile({
  person,
  description,
}: {
  person: PersonRef;
  description: string | null;
}) {
  const queryClient = useQueryClient();
  const toasts = useToastManager();
  const looks = usePersonLooks();
  const look = looks.get(person.id);
  const file = useRef<HTMLInputElement>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.people.key() });
  const onError = (error: unknown) => toasts.add({ title: errorMessage(error) });
  const setProfile = useMutation(
    orpc.people.setProfile.mutationOptions({ onSuccess: refresh, onError }),
  );
  const setPhoto = useMutation(
    orpc.people.setPhoto.mutationOptions({ onSuccess: refresh, onError }),
  );
  const current = personTint(person.id, look?.tint ?? null);
  return (
    // One column, as Settings' pages.
    <div className="max-w-[40rem]">
      <SettingsGroup>
        <SettingsRow
          label={m.person_photo()}
          control={
            <span className="flex items-center gap-xs">
              {look?.photo == null ? null : (
                <Button
                  variant="ghost"
                  disabled={setPhoto.isPending}
                  onClick={() => setPhoto.mutate({ personId: person.id, photo: null })}
                >
                  {m.person_photo_remove()}
                </Button>
              )}
              <Button
                variant="secondary"
                isPending={setPhoto.isPending}
                onClick={() => file.current?.click()}
              >
                {m.person_photo_pick()}
              </Button>
              <input
                ref={file}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                className="hidden"
                onChange={(event) => {
                  const chosen = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (chosen === undefined) return;
                  smallPhoto(chosen).then(
                    (photo) => setPhoto.mutate({ personId: person.id, photo }),
                    () => toasts.add({ title: m.person_photo_unreadable() }),
                  );
                }}
              />
            </span>
          }
        />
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
