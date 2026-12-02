import type { ComponentProps, ReactNode } from "react";
import { CircleXIcon, InfoIcon, WarningIcon } from "../icon";
import { cn } from "../lib/cn";

// Sondine Notice (ADR 057; Téo, 2026-12-01: a line of red text read as
// broken). What went wrong or needs a look, said calmly: a soft surface, the
// status in the icon's color only, the words in the text color, and the way
// out beside them when there is one. The theme has no Notice specification:
// it is built from the foundations, as Badge is.

const tone = {
  error: { icon: <CircleXIcon />, color: "text-error" },
  warning: { icon: <WarningIcon />, color: "text-warning" },
  neutral: { icon: <InfoIcon />, color: "text-cte-text-muted" },
} as const;

export interface NoticeProps extends Omit<ComponentProps<"div">, "children"> {
  variant?: keyof typeof tone;
  children: ReactNode;
  /** The one thing to do about it: a Button, kept beside the words. */
  action?: ReactNode;
}

/** A calm message about a problem; an error is announced (role="alert"). */
export function Notice({ variant = "error", children, action, className, ...props }: NoticeProps) {
  const { icon, color } = tone[variant];
  return (
    <div
      data-slot="notice"
      data-variant={variant}
      role={variant === "error" ? "alert" : "status"}
      className={cn(
        "flex items-start gap-xs corner-s bg-neutral-2 px-s py-xs text-body-s text-cte-text",
        "inset-ring-s inset-ring-neutral-4-transparent",
        className,
      )}
      {...props}
    >
      <span
        data-slot="notice-icon"
        className={cn("flex h-(--line-s) shrink-0 items-center", color)}
      >
        {icon}
      </span>
      <div data-slot="notice-text" className="min-w-0 flex-1">
        {children}
      </div>
      {action === undefined ? null : (
        <div data-slot="notice-action" className="-my-xxs shrink-0">
          {action}
        </div>
      )}
    </div>
  );
}
