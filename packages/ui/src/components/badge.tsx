import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../lib/cn";

// Sondine Badge. The theme has no Badge specification, so it is built from
// the foundations (a coverage gap):
// - neutral uses the theme's option badge role (Neutral 4 fill, Neutral 10 label);
// - status variants are neutral chips with the status in a dot, or in the
//   icon when there is one (Téo, 2026-12-01: filled, then tinted greens,
//   yellows and reds read loud): the color marks, the words stay the text's.
// The label uses the detail typography (XS) at the medium label weight, in a
// box one S line high so a badge never grows a row of S text. The edge is a
// ring at the theme's border width (0 in this theme).
/** A status badge: the neutral chip, and its color in a dot unless an icon says it. */
const statusChip = [
  "bg-option-badge-background text-option-badge-foreground ring-transparent",
  "before:size-xs before:shrink-0 before:corner-full before:content-['']",
  "has-[[data-slot=icon]]:before:hidden",
];

const badgeVariants = cva(
  [
    "inline-flex min-h-(--line-m) shrink-0 items-center justify-center gap-xs whitespace-nowrap",
    "corner-xs px-s ring-s",
    "font-body font-medium text-body-xs tabular-nums",
    "focus-ring",
    "**:data-[slot=icon]:pointer-events-none **:data-[slot=icon]:shrink-0",
  ],
  {
    variants: {
      variant: {
        neutral: "bg-option-badge-background text-option-badge-foreground ring-border-default",
        success: [statusChip, "before:bg-success **:data-[slot=icon]:text-success"],
        warning: [statusChip, "before:bg-warning **:data-[slot=icon]:text-warning"],
        error: [statusChip, "before:bg-error **:data-[slot=icon]:text-error"],
      },
    },
    defaultVariants: {
      variant: "neutral",
    },
  },
);

export interface BadgeProps
  extends useRender.ComponentProps<"span">, VariantProps<typeof badgeVariants> {}

/**
 * A short status or count label, for example "Transcrite" or "3". A span by
 * default; `render` swaps the element (a link, a list item). A badge is not a
 * control: use Button or Toggle for actions.
 */
export function Badge({ className, variant, render, ref, ...props }: BadgeProps) {
  const defaultProps = {
    "data-slot": "badge",
    "data-variant": variant ?? "neutral",
    className: cn(badgeVariants({ variant }), className),
  };
  return useRender({
    defaultTagName: "span",
    render,
    ref,
    props: mergeProps<"span">(defaultProps, props),
  });
}

export { badgeVariants };
