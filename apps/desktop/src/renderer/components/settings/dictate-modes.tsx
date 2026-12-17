import type { DictationSettings } from "@sondine/api";
import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogPopup,
  DialogTitle,
} from "@sondine/ui/components/dialog";
import { ChevronRightIcon } from "@sondine/ui/icon";
import { useId, useState } from "react";
import { m } from "../../paraglide/messages.js";

// « Mode du raccourci » (ADR 056), as Hex shows it: each mode with a short
// loop of what the key does (the upper line) and what is recorded (the lower
// one, hatched when hands-free). Drawn here, nothing taken from Hex.

type Mode = DictationSettings["mode"];

/** A span of the 4 s loop, in fractions of it. */
type Span = readonly [number, number];

interface Demo {
  /** The key down. */
  readonly key: readonly Span[];
  /** Recording while held. */
  readonly held: readonly Span[];
  /** Recording hands-free. */
  readonly free: readonly Span[];
}

const TAP = 0.025;

const DEMOS: Readonly<Record<Mode, Demo>> = {
  "hold-or-double-tap": {
    key: [
      [0.03, 0.03 + TAP],
      [0.09, 0.09 + TAP],
      [0.38, 0.38 + TAP],
      [0.55, 0.92],
    ],
    held: [[0.55, 0.92]],
    free: [[0.09, 0.38 + TAP]],
  },
  hold: {
    key: [
      [0.05, 0.4],
      [0.55, 0.92],
    ],
    held: [
      [0.05, 0.4],
      [0.55, 0.92],
    ],
    free: [],
  },
  tap: {
    key: [
      [0.05, 0.05 + TAP],
      [0.4, 0.4 + TAP],
      [0.55, 0.55 + TAP],
      [0.9, 0.9 + TAP],
    ],
    held: [],
    free: [
      [0.05, 0.4 + TAP],
      [0.55, 0.9 + TAP],
    ],
  },
  "double-tap": {
    key: [
      [0.03, 0.03 + TAP],
      [0.09, 0.09 + TAP],
      [0.42, 0.42 + TAP],
      [0.6, 0.6 + TAP],
      [0.82, 0.82 + TAP],
      [0.88, 0.88 + TAP],
    ],
    held: [],
    free: [
      [0.09, 0.42 + TAP],
      [0.88, 0.97],
    ],
  },
};

export const MODES: readonly Mode[] = ["hold-or-double-tap", "hold", "tap", "double-tap"];

export function modeLabel(mode: Mode): string {
  return {
    "hold-or-double-tap": m.settings_dictate_mode_hold_or_double_tap,
    hold: m.settings_dictate_mode_hold,
    tap: m.settings_dictate_mode_tap,
    "double-tap": m.settings_dictate_mode_double_tap,
  }[mode]();
}

function modeHint(mode: Mode, oneKey: boolean): string {
  if (mode === "double-tap" && oneKey) return m.settings_dictate_mode_double_tap_needs_chord();
  return {
    "hold-or-double-tap": m.settings_dictate_mode_hold_or_double_tap_hint,
    hold: m.settings_dictate_mode_hold_hint,
    tap: m.settings_dictate_mode_tap_hint,
    "double-tap": m.settings_dictate_mode_double_tap_hint,
  }[mode]();
}

/** The row's value, opening the dialog. */
export function ModeChooser({
  value,
  keyLabel,
  oneKey,
  onChange,
}: {
  value: Mode;
  /** The shortcut, short, on the demo's key. */
  keyLabel: string;
  /** The shortcut is one key alone: no double tap only. */
  oneKey: boolean;
  onChange: (mode: Mode) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button variant="ghost" onClick={() => setOpen(true)}>
        {modeLabel(value)}
        <ChevronRightIcon />
      </Button>
      <DialogPopup className="w-[min(40rem,calc(100vw-var(--space-xl)))]">
        <DialogTitle>{m.settings_dictate_mode()}</DialogTitle>
        <div
          role="radiogroup"
          aria-label={m.settings_dictate_mode()}
          className="flex flex-col gap-s"
        >
          {MODES.map((mode) => {
            const disabled = mode === "double-tap" && oneKey;
            const checked = mode === value;
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={checked}
                disabled={disabled}
                onClick={() => onChange(mode)}
                className={cn(
                  "flex items-center gap-m rounded-m bg-cte-surface p-m text-start outline-none",
                  "focus-visible:ring-2 focus-visible:ring-cte-focus disabled:opacity-50",
                  checked ? "ring-2 ring-cte-accent" : "ring-1 ring-cte-border",
                )}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">{modeLabel(mode)}</span>
                  <span className="text-body-s text-cte-text-muted">{modeHint(mode, oneKey)}</span>
                </span>
                <ModeDemo mode={mode} keyLabel={keyLabel} still={disabled} />
              </button>
            );
          })}
        </div>
        <DialogFooter>
          <DialogClose variant="secondary">{m.settings_dictate_done()}</DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

const LOOP_S = 4;
const WIDTH = 160;
const LANE = 6;

/** What `spans` hold at each moment, for a discrete SMIL animation. */
function steps(spans: readonly Span[]): { values: string; keyTimes: string } {
  const times = [0];
  const values = ["0"];
  for (const [from, to] of spans) {
    times.push(from, to);
    values.push("1", "0");
  }
  return { values: values.join(";"), keyTimes: times.join(";") };
}

function ModeDemo({ mode, keyLabel, still }: { mode: Mode; keyLabel: string; still: boolean }) {
  const id = useId();
  const demo = DEMOS[mode];
  const reduce =
    still ||
    (typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true);
  const pressed = steps(demo.key);
  const x = (at: number) => at * WIDTH;
  const bar = (span: Span, y: number, fill: string, className: string) => (
    <rect
      key={`${y}-${span[0]}`}
      x={x(span[0])}
      y={y}
      width={Math.max(2, x(span[1]) - x(span[0]))}
      height={LANE}
      rx={LANE / 2}
      fill={fill}
      className={className}
    />
  );
  return (
    <span aria-hidden className="flex shrink-0 items-center gap-s">
      <span className="relative inline-flex h-l min-w-[2.5rem] items-center justify-center rounded-s bg-cte-surface-muted px-xs font-mono text-body-xs ring-1 ring-cte-border">
        {keyLabel}
        {reduce ? null : (
          <svg className="absolute inset-0 size-full" preserveAspectRatio="none" viewBox="0 0 1 1">
            <rect width="1" height="1" rx="0.15" className="fill-cte-text" opacity="0">
              <animate
                attributeName="opacity"
                dur={`${LOOP_S}s`}
                repeatCount="indefinite"
                calcMode="discrete"
                values={pressed.values
                  .split(";")
                  .map((value) => (value === "1" ? "0.18" : "0"))
                  .join(";")}
                keyTimes={pressed.keyTimes}
              />
            </rect>
          </svg>
        )}
      </span>
      <svg width={WIDTH} height={LANE * 3} viewBox={`0 0 ${WIDTH} ${LANE * 3}`}>
        <defs>
          <pattern
            id={`${id}-hatch`}
            width="4"
            height="4"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <rect width="2" height="4" className="fill-cte-danger" />
          </pattern>
          <clipPath id={`${id}-reveal`}>
            <rect x="0" y="0" width={reduce ? WIDTH : 0} height={LANE * 3}>
              {reduce ? null : (
                <animate
                  attributeName="width"
                  dur={`${LOOP_S}s`}
                  repeatCount="indefinite"
                  values={`0;${WIDTH};${WIDTH}`}
                  keyTimes="0;0.97;1"
                />
              )}
            </rect>
          </clipPath>
        </defs>
        <rect y={0} width={WIDTH} height={LANE} rx={LANE / 2} className="fill-cte-surface-muted" />
        <rect
          y={LANE * 2}
          width={WIDTH}
          height={LANE}
          rx={LANE / 2}
          className="fill-cte-surface-muted"
        />
        <g clipPath={`url(#${id}-reveal)`}>
          {demo.key.map((span) => bar(span, 0, "currentColor", "text-cte-text-muted"))}
          {demo.held.map((span) => bar(span, LANE * 2, "currentColor", "text-cte-danger"))}
          {demo.free.map((span) => bar(span, LANE * 2, `url(#${id}-hatch)`, ""))}
        </g>
      </svg>
    </span>
  );
}
