import { cn } from "@sondine/ui";

// The small popovers' parts (tags, a note or a file, a voice): one field and
// quiet rows, the same everywhere (Téo, 2026-11-29: the tag popover is the
// model). Square corners, as a menu's items, inside the popup's padding.

/** A popover's text field: light, with a thin edge when focused, not the 2px outline. */
export const popoverFieldClassName = cn(
  "w-full min-w-0 corner-xs bg-neutral-2 p-xs",
  "font-body font-regular text-body-s text-cte-text placeholder:text-cte-text-muted",
  "outline-none ring-[1px] ring-transparent focus:ring-neutral-5",
  "transition-[box-shadow] duration-motion ease-motion motion-reduce:transition-none",
);

/** One choice, a quiet row like a menu's; its icon muted. */
export const popoverRowClassName = cn(
  "flex w-full items-center gap-xs corner-xs p-xs text-start",
  "font-body font-regular text-body-s text-cte-text",
  "transition-[background-color] duration-motion ease-motion motion-reduce:transition-none",
  "control-hover:bg-neutral-2 focus-ring",
  "**:data-[slot=icon]:shrink-0 **:data-[slot=icon]:text-cte-text-muted",
);
