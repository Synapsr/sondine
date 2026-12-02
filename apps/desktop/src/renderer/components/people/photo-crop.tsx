import type { Cropper as CropperApi } from "@zriz/core";
import { exportCrop } from "@zriz/core/dom";
import * as Cropper from "@zriz/react/cropper";
import { Button } from "@sondine/ui/components/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogPopup,
  DialogTitle,
} from "@sondine/ui/components/dialog";
import { useRef, useState } from "react";
import { m } from "../../paraglide/messages.js";

// A person's photo, framed before it is kept (Téo, 2026-12-02): a round
// crop over the picked, dropped or pasted image, moved and zoomed by hand
// (zriz, MIT, no network). Under the window's policy (ADR 010) zriz paints
// in a canvas and exports on the page, without its worker or Blob URLs.

/** The photo's side, in pixels: small enough for the database, sharp at 2× in a 4rem avatar. */
const PHOTO_SIDE = 192;
/** Below core's limit (64 KiB of image), counted on the base64. */
const MAX_PHOTO_URL = 86_000;

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () =>
      typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("read")),
    );
    reader.addEventListener("error", () => reject(reader.error ?? new Error("read")));
    reader.readAsDataURL(blob);
  });

/** The framed square, small, as a WebP `data:` URL under core's limit. */
async function framedPhoto(cropper: CropperApi): Promise<string> {
  for (const quality of [0.86, 0.7, 0.5]) {
    const result = await exportCrop(cropper, {
      type: "image/webp",
      quality,
      maxSize: { width: PHOTO_SIDE, height: PHOTO_SIDE },
    });
    const url = await dataUrl(result.blob);
    if (url.length <= MAX_PHOTO_URL) return url;
  }
  throw new Error("too large");
}

export function PhotoCrop({
  file,
  onUse,
  onCancel,
  onUnreadable,
}: {
  /** The image to frame; null closes the window. */
  file: File | null;
  onUse: (photo: string) => void;
  onCancel: () => void;
  onUnreadable: () => void;
}) {
  const cropper = useRef<CropperApi>(null);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  return (
    <Dialog
      open={file !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setReady(false);
      }}
    >
      <DialogPopup className="w-[min(24rem,calc(100vw-var(--space-xl)))]">
        <DialogTitle>{m.person_photo_crop_title()}</DialogTitle>
        <DialogDescription>{m.person_photo_crop_line()}</DialogDescription>
        <Cropper.Root
          src={file}
          shape="circle"
          actionsRef={cropper}
          onLoad={() => setReady(true)}
          onError={() => onUnreadable()}
          className="flex flex-col items-center"
        >
          <Cropper.Viewport className="aspect-square w-full overflow-hidden corner-m bg-neutral-10">
            <Cropper.Image />
            <Cropper.Mask />
            <Cropper.Area aria-label={m.person_photo_crop_area()} />
          </Cropper.Viewport>
        </Cropper.Root>
        <DialogFooter>
          <Button variant="ghost" onClick={onCancel}>
            {m.cancel()}
          </Button>
          <Button
            disabled={!ready}
            isPending={saving}
            onClick={() => {
              const current = cropper.current;
              if (current === null) return;
              setSaving(true);
              framedPhoto(current)
                .then(onUse, onUnreadable)
                .finally(() => setSaving(false));
            }}
          >
            {m.person_photo_crop_use()}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
