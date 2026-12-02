import type { TranscriptSegment } from "@sondine/api";
import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { ArrowUpIcon } from "@sondine/ui/icon";
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { currentMatchClassName, highlightParts, matchClassName } from "../../lib/highlight";
import { clock } from "../../lib/labels";
import { scrollBehavior } from "../../lib/scroll-behavior";
import { formatOffset } from "../../lib/time";
import { m } from "../../paraglide/messages.js";

// Near-live text (architecture §10) read as text, not as a list (Téo,
// 2026-12-02): the live engine knows no voices, so no column names one; the
// sentences run on in paragraphs cut at the pauses, each paragraph's time in
// the margin, and the sentence being said ends the last one. A click on a
// sentence plays from there. The page follows what is said while its end is
// in view; scrolled up, « Revenir au direct » brings it back.

/** A pause this long starts a new paragraph. */
const PAUSE_MS = 4_000;
/** A paragraph holds about this much speech before the next pause cuts it. */
const PARAGRAPH_MS = 60_000;

interface Paragraph {
  readonly key: number;
  readonly startMs: number;
  readonly indexes: readonly number[];
}

export function paragraphsOf(segments: readonly TranscriptSegment[]): Paragraph[] {
  const paragraphs: { key: number; startMs: number; indexes: number[] }[] = [];
  let lastEnd = Number.NEGATIVE_INFINITY;
  segments.forEach((segment, index) => {
    const last = paragraphs.at(-1);
    const pause = segment.startMs - lastEnd;
    const long = last !== undefined && segment.startMs - last.startMs > PARAGRAPH_MS;
    if (last === undefined || pause >= PAUSE_MS || (long && pause >= PAUSE_MS / 4)) {
      paragraphs.push({ key: segment.id, startMs: segment.startMs, indexes: [index] });
    } else last.indexes.push(index);
    lastEnd = Math.max(lastEnd, segment.endMs);
  });
  return paragraphs;
}

const scroller = () => document.getElementById("main");

export function LiveText({
  segments,
  episodeStart,
  playing,
  currentMatch,
  saying,
  ongoing,
  register,
  onPlay,
  onKey,
}: {
  segments: readonly TranscriptSegment[];
  episodeStart: number;
  /** The sentence playing, by index; -1 when none. */
  playing: number;
  /** The search's current match, by index; -1 when none. */
  currentMatch: number;
  /** What is being said now, not yet a sentence; empty when nothing is. */
  saying: string;
  /** The conversation goes on: the page follows it. */
  ongoing: boolean;
  register: (index: number, element: HTMLElement | null) => void;
  onPlay: (index: number, event: MouseEvent<HTMLElement>) => void;
  onKey: (event: KeyboardEvent<HTMLElement>, index: number) => void;
}) {
  const paragraphs = useMemo(() => paragraphsOf(segments), [segments]);
  const end = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  // Following: while the end is in view, new words keep it there.
  useEffect(() => {
    const target = end.current;
    const root = scroller();
    if (!ongoing || target === null) return;
    const observer = new IntersectionObserver(
      ([entry]) => setAway(entry !== undefined && !entry.isIntersecting),
      { root, rootMargin: "0px 0px 96px 0px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [ongoing]);
  const follow = ongoing && !away;
  useEffect(() => {
    if (follow) end.current?.scrollIntoView({ block: "end", behavior: scrollBehavior() });
  }, [follow, segments.length, saying]);
  // Nothing written yet, words being said: they open the first paragraph.
  const shown =
    paragraphs.length === 0 && saying !== ""
      ? [{ key: 0, startMs: Date.now(), indexes: [] }]
      : paragraphs;
  return (
    <div className="relative flex flex-col">
      <ol aria-label={m.episode_transcript()} className="flex max-w-[52rem] flex-col gap-m">
        {shown.map((paragraph, at) => (
          <li key={paragraph.key} className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-s">
            <span
              title={clock(paragraph.startMs)}
              className="pt-[calc((var(--line-m)-var(--line-s))/2)] font-data text-body-xs tabular-nums text-cte-text-muted"
            >
              {formatOffset(paragraph.startMs - episodeStart)}
            </span>
            <p className="text-body-m text-cte-text">
              {paragraph.indexes.map((index) => {
                const segment = segments[index];
                if (segment === undefined) return null;
                return (
                  <Fragment key={segment.id}>
                    {/* A span, not a button: a sentence wraps inside its paragraph like text. */}
                    <span
                      ref={(element) => register(index, element)}
                      data-segment-id={segment.id}
                      role="button"
                      tabIndex={0}
                      aria-current={index === playing ? "time" : undefined}
                      aria-description={m.episode_segment_play({
                        time: formatOffset(segment.startMs - episodeStart),
                      })}
                      onClick={(event) => onPlay(index, event)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          event.currentTarget.click();
                        } else onKey(event, index);
                      }}
                      className={cn(
                        "chat-step-in cursor-pointer corner-xs select-text focus-ring",
                        "transition-[background-color] duration-motion ease-motion motion-reduce:transition-none",
                        "box-decoration-clone hover:bg-neutral-2",
                        index === playing && "bg-neutral-3",
                      )}
                    >
                      {/* A search's words, marked as in a turn's sentence. */}
                      {highlightParts(segment.text, segment.highlights).map((part, at) =>
                        part.match ? (
                          <mark
                            key={at}
                            className={cn(
                              "font-medium",
                              index === currentMatch ? currentMatchClassName : matchClassName,
                            )}
                          >
                            {part.text}
                          </mark>
                        ) : (
                          <span key={at}>{part.text}</span>
                        ),
                      )}
                    </span>{" "}
                  </Fragment>
                );
              })}
              {at === shown.length - 1 && saying !== "" ? (
                <span aria-live="polite" className="chat-shimmer">
                  {saying}…
                </span>
              ) : null}
            </p>
          </li>
        ))}
      </ol>
      <div ref={end} aria-hidden className="h-xs" />
      {ongoing && away ? (
        <div className="pointer-events-none sticky bottom-m flex justify-center">
          <Button
            variant="secondary"
            className="pointer-events-auto shadow-m"
            onClick={() =>
              end.current?.scrollIntoView({ block: "end", behavior: scrollBehavior() })
            }
          >
            <ArrowUpIcon className="rotate-180" />
            {m.live_back()}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
