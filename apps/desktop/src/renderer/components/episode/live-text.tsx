import type { TranscriptSegment } from "@sondine/api";
import { cn } from "@sondine/ui";
import {
  Fragment,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { currentMatchClassName, highlightParts, matchClassName } from "../../lib/highlight";
import { clock, voiceName } from "../../lib/labels";
import { scrollBehavior } from "../../lib/scroll-behavior";
import { formatOffset } from "../../lib/time";
import type { Voice } from "../../lib/voices";
import { m } from "../../paraglide/messages.js";
import {
  liveParagraphs,
  readsTheSame,
  sentenceKey,
  writtenParagraphs,
  type Paragraph,
  type Saying,
} from "./live-view";
import { VoiceAvatar } from "./voice-badge";

// Near-live text (architecture §10) read as text, not as a list (Téo,
// 2026-12-02): the sentences run on in paragraphs. Where voices are told
// apart (ADR 068), a paragraph is a turn, under its voice's face and name as
// in the final transcript; elsewhere they are cut at the pauses, each one's
// time in the margin. The sentence being said ends the last one, or begins
// the next when another voice says it, or one not known yet. A click on a
// sentence plays from there. The page follows what is said while its end is
// in view; scrolled up, the transcript's way down (scroll-ends.tsx), named
// « Revenir au direct » then, brings it back.

const scroller = () => document.getElementById("main");

interface LiveTextProps {
  segments: readonly TranscriptSegment[];
  episodeStart: number;
  /** The sentence playing, by index; -1 when none. */
  playing: number;
  /** The search's current match, by index; -1 when none. */
  currentMatch: number;
  /** The voices by speaker label where they are told apart; null elsewhere. */
  voices: ReadonlyMap<string, Voice> | null;
  saying: Saying;
  /** The conversation goes on: the page follows it. */
  ongoing: boolean;
  register: (index: number, element: HTMLElement | null) => void;
  onPlay: (index: number, event: MouseEvent<HTMLElement>) => void;
  onKey: (event: KeyboardEvent<HTMLElement>, index: number) => void;
}

export function LiveText({
  segments,
  episodeStart,
  playing,
  currentMatch,
  voices,
  saying,
  ongoing,
  register,
  onPlay,
  onKey,
}: LiveTextProps) {
  const written = useMemo(() => writtenParagraphs(segments, voices), [segments, voices]);
  const paragraphs = useMemo(
    () => liveParagraphs(written, voices, saying),
    [written, voices, saying],
  );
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
  return (
    <div className="flex flex-col">
      <ol aria-label={m.episode_transcript()} className="flex max-w-[52rem] flex-col gap-m">
        {paragraphs.map((paragraph, place) => (
          <LiveParagraph
            key={paragraph.key}
            paragraph={paragraph}
            segments={segments}
            episodeStart={episodeStart}
            playing={paragraph.indexes.includes(playing) ? playing : -1}
            currentMatch={paragraph.indexes.includes(currentMatch) ? currentMatch : -1}
            saying={place === paragraphs.length - 1 ? saying.text : ""}
            register={register}
            onPlay={onPlay}
            onKey={onKey}
          />
        ))}
      </ol>
      <div ref={end} aria-hidden className="h-xs" />
    </div>
  );
}

interface LiveParagraphProps extends Pick<LiveTextProps, "register" | "onPlay" | "onKey"> {
  paragraph: Paragraph;
  segments: readonly TranscriptSegment[];
  episodeStart: number;
  playing: number;
  currentMatch: number;
  /** The words being said, where they end this paragraph; empty elsewhere. */
  saying: string;
}

/** The text arrives whole, under new ids, at each new sentence: most of it did not change. */
function looksTheSame(a: LiveParagraphProps, b: LiveParagraphProps): boolean {
  return (
    a.saying === b.saying &&
    a.playing === b.playing &&
    a.currentMatch === b.currentMatch &&
    a.episodeStart === b.episodeStart &&
    a.register === b.register &&
    a.onPlay === b.onPlay &&
    a.onKey === b.onKey &&
    readsTheSame(a.paragraph, a.segments, b.paragraph, b.segments)
  );
}

/** One paragraph, drawn again only when something in it changes. */
const LiveParagraph = memo(function LiveParagraph({
  paragraph,
  segments,
  episodeStart,
  playing,
  currentMatch,
  saying,
  register,
  onPlay,
  onKey,
}: LiveParagraphProps) {
  return (
    <li
      className={cn(
        "grid",
        paragraph.voice === undefined
          ? "grid-cols-[3.5rem_minmax(0,1fr)] gap-s"
          : "grid-cols-[1.75rem_minmax(0,1fr)] gap-x-s",
      )}
    >
      {paragraph.voice === undefined ? (
        <Time
          atMs={paragraph.startMs}
          episodeStart={episodeStart}
          className="pt-[calc((var(--line-m)-var(--line-s))/2)]"
        />
      ) : (
        <TurnHead paragraph={paragraph} voice={paragraph.voice} episodeStart={episodeStart} />
      )}
      <p className="col-start-2 text-body-m text-cte-text">
        {paragraph.indexes.map((index) => {
          const segment = segments[index];
          if (segment === undefined) return null;
          return (
            <Fragment key={sentenceKey(segment)}>
              {/* A span, not a button: a sentence wraps inside its paragraph like text. */}
              <span
                ref={(element) => register(index, element)}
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
        {saying === "" ? null : (
          <span aria-live="polite" className="chat-shimmer">
            {saying}…
          </span>
        )}
      </p>
    </li>
  );
}, looksTheSame);

function Time({
  atMs,
  episodeStart,
  className,
}: {
  atMs: number | null;
  episodeStart: number;
  className?: string;
}) {
  if (atMs === null) return null;
  return (
    <span
      title={clock(atMs)}
      className={cn("font-data text-body-xs tabular-nums text-cte-text-muted", className)}
    >
      {formatOffset(atMs - episodeStart)}
    </span>
  );
}

/** A turn's face, name and time, as in the final transcript; nothing of a voice not known. */
function TurnHead({
  paragraph,
  voice,
  episodeStart,
}: {
  paragraph: Paragraph;
  voice: Voice;
  episodeStart: number;
}) {
  const known = voice.kind !== "unknown";
  if (!known && paragraph.startMs === null) return null;
  return (
    <>
      {known ? (
        <VoiceAvatar
          name={voice.kind === "self" ? voiceName(voice) : null}
          voice={voice}
          className="self-center"
        />
      ) : null}
      <div className="col-start-2 flex min-h-[1.75rem] items-center gap-x-xs">
        {known ? (
          <span className="font-body font-medium text-body-s">{voiceName(voice)}</span>
        ) : null}
        <Time atMs={paragraph.startMs} episodeStart={episodeStart} />
      </div>
    </>
  );
}
