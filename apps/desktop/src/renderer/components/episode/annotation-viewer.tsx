import type { ContextAnnotation } from "@sondine/api";
import { Dialog, DialogCornerClose, DialogPopup, DialogTitle } from "@sondine/ui/components/dialog";
import { m } from "../../paraglide/messages.js";
import { useTakePlayerKeys } from "../../shortcuts/shortcuts-provider";
import { filmClock } from "./annotation-film";

// An annotation's keyframe opened large in the window (ADR 065, Téo's fifth
// test): « quand on clique sur une image, faudrait l'ouvrir en plus grand »,
// « pouvoir avec la flèche changer d'image ». ← and → go to the image before
// or after, Escape closes. No words beyond its number and its time.

type Keyframe = ContextAnnotation["keyframes"][number];

/** The keyframe at `index` of `count`, `step` away, staying within them. */
export function steppedKeyframe(index: number, step: -1 | 1, count: number): number {
  return Math.min(Math.max(index + step, 0), Math.max(count - 1, 0));
}

export function AnnotationViewer({
  keyframes,
  open,
  onOpen,
}: {
  keyframes: readonly Keyframe[];
  /** The keyframe shown (its place in `keyframes`), or null when closed. */
  open: number | null;
  onOpen: (index: number | null) => void;
}) {
  const keyframe = open === null ? undefined : keyframes[open];
  // ← → are the viewer's while it shows, never the player's (5 s back or on).
  useTakePlayerKeys(keyframe !== undefined);
  return (
    <Dialog
      open={keyframe !== undefined}
      onOpenChange={(next) => {
        if (!next) onOpen(null);
      }}
    >
      <DialogPopup
        className="w-[min(80rem,calc(100vw-var(--space-xl)))]"
        onKeyDown={(event) => {
          if (open === null || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
          event.preventDefault();
          onOpen(steppedKeyframe(open, event.key === "ArrowLeft" ? -1 : 1, keyframes.length));
        }}
      >
        {keyframe === undefined ? null : (
          <>
            <DialogTitle className="font-data tabular-nums">
              {m.context_annotation_viewer({
                index: keyframe.index,
                time: filmClock(keyframe.tMs),
              })}
            </DialogTitle>
            <DialogCornerClose aria-label={m.context_annotation_viewer_close()} />
            {keyframe.image === null ? null : (
              <img
                src={keyframe.image}
                alt=""
                className="block max-h-[calc(100dvh-10rem)] w-full object-contain"
                draggable={false}
              />
            )}
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}
