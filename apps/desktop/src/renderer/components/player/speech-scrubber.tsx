import { Slider } from "@base-ui/react/slider";
import { cn } from "@sondine/ui";
import { memo, useState } from "react";
import type { Voice } from "../../lib/voices";
import { useVoiceTint } from "../people/person-looks";
import type { SpeechLane } from "./player-time";

// The player's position control: an accessible slider (the thumb is a native
// range input, so arrows, Page Up/Down, Home and End work, and screen readers
// read the time) whose track shows where each voice speaks. A drag only moves
// the playhead; the player seeks when it is released, so a drag does not
// stream every position it crosses.

const laneColor = (voice: Voice) => {
  switch (voice.kind) {
    case "self":
      return "bg-color-1";
    case "person":
    case "other":
      return voice.number % 2 === 1 ? "bg-neutral-7" : "bg-neutral-5";
    case "unknown":
      return "bg-neutral-5";
    case "track":
      return voice.track === "microphone" ? "bg-neutral-7" : "bg-neutral-5";
  }
};

const first = (value: number | readonly number[]) =>
  typeof value === "number" ? value : (value[0] ?? 0);

export interface SpeechScrubberProps {
  readonly seconds: number;
  readonly durationSeconds: number;
  readonly lanes: readonly SpeechLane[];
  /** The scrubber's height, a CSS length of the theme's tokens; the default line when absent. */
  readonly height?: string | undefined;
  /** Search matches, as fractions of the timeline. */
  readonly marks?: readonly number[];
  /**
   * Each person's lane in their avatar's colours, when their faces are not
   * beside the lanes (many voices, Téo, 2026-12-03).
   */
  readonly tinted?: boolean;
  readonly onSeek: (seconds: number) => void;
  readonly label: string;
  readonly valueText: (seconds: number) => string;
}

export function SpeechScrubber({
  seconds,
  durationSeconds,
  lanes,
  height,
  marks = [],
  tinted = false,
  onSeek,
  label,
  valueText,
}: SpeechScrubberProps) {
  const [held, setHeld] = useState<number | null>(null);
  const value = held ?? seconds;
  return (
    <Slider.Root
      value={Math.min(value, durationSeconds)}
      min={0}
      max={Math.max(durationSeconds, 1)}
      step={1}
      largeStep={10}
      onValueChange={(next) => setHeld(first(next))}
      onValueCommitted={(next) => {
        setHeld(null);
        onSeek(first(next));
      }}
      className="min-w-0 flex-1"
    >
      <Slider.Control
        // The track's ground and its side inset are the control's: Base UI measures a click
        // or a drag inside the control's padding, and the thumb across the track, so both
        // span the voices' marks exactly, from the first to the last (Téo, 2026-12-03).
        className="relative flex h-xl w-full cursor-pointer touch-none items-center corner-s bg-neutral-3 px-xxs select-none"
        // A little taller with many voices, never more than the play button beside it (Téo, 2026-12-03).
        style={height === undefined ? undefined : { height }}
      >
        <Slider.Track
          className={cn(
            "relative flex h-full w-full flex-col justify-center overflow-visible py-xxs",
            // Many voices: thin lanes close together, about 4 px each.
            lanes.length > 2 ? "gap-[calc(var(--space-xxs)/2)]" : "gap-xxs",
          )}
        >
          <ScrubberMarks marks={marks} />
          <ScrubberLanes lanes={lanes} tinted={tinted} />
          <Slider.Thumb
            aria-label={label}
            getAriaValueText={(_formatted, current) => valueText(current)}
            className={cn(
              "h-[calc(100%+var(--space-xs))] w-xxs corner-full bg-neutral-10",
              "focus-ring-within",
            )}
          />
        </Slider.Track>
      </Slider.Control>
    </Slider.Root>
  );
}

const ScrubberMarks = memo(function ScrubberMarks({ marks }: { marks: readonly number[] }) {
  return (
    <>
      {marks.map((mark, index) => (
        <span
          key={index}
          aria-hidden
          className="pointer-events-none absolute -top-xxs size-xxs -translate-x-1/2 corner-full bg-color-1"
          style={{ left: `${mark * 100}%` }}
        />
      ))}
    </>
  );
});

const ScrubberLanes = memo(function ScrubberLanes({
  lanes,
  tinted,
}: {
  lanes: readonly SpeechLane[];
  tinted: boolean;
}) {
  return (
    <>
      {lanes.map((lane, index) => (
        <Lane key={index} lane={lane} tinted={tinted} />
      ))}
    </>
  );
});

const Lane = memo(function Lane({ lane, tinted }: { lane: SpeechLane; tinted: boolean }) {
  const tint = useVoiceTint(lane.voice);
  // The avatar's own colour, flat: its gradient and grain do not read on a thin line.
  const avatar = tinted && tint !== null;
  const color = avatar ? tint.avatar : laneColor(lane.voice);
  return (
    <span aria-hidden className="relative min-h-[calc(var(--space-xxs)/2)] flex-1">
      {lane.spans.map((span, spanIndex) => (
        <span
          key={spanIndex}
          // The track's corner less its inset: the marks at its ends follow its curve.
          className={cn(
            "absolute inset-y-0 min-w-px rounded-[calc(var(--radius-s)-var(--space-xxs))]",
            color,
          )}
          style={{
            left: `${span.start * 100}%`,
            width: `${(span.end - span.start) * 100}%`,
            ...(avatar ? { background: "var(--sky-mid)" } : {}),
          }}
        />
      ))}
    </span>
  );
});
