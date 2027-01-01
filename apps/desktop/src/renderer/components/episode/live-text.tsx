import type { TranscriptSegment } from "@sondine/api";
import { cn } from "@sondine/ui";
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
import { clock, voiceName } from "../../lib/labels";
import { scrollBehavior } from "../../lib/scroll-behavior";
import { formatOffset } from "../../lib/time";
import { sameVoice, voiceOfLabel, type Voice } from "../../lib/voices";
import { m } from "../../paraglide/messages.js";
import { groupTurns } from "./transcript-view";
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

/** A pause this long starts a new paragraph. */
const PAUSE_MS = 4_000;
/** A paragraph holds about this much speech before the next pause cuts it. */
const PARAGRAPH_MS = 60_000;

interface Paragraph {
  readonly key: number;
  /** Null for the sentence being said alone: it has no time yet. */
  readonly startMs: number | null;
  readonly indexes: readonly number[];
  /** Who says it, where voices are told apart. */
  readonly voice?: Voice;
}

/** The sentence being said now, and the label of the voice saying it. */
export interface Saying {
  /** Empty when nothing is being said. */
  readonly text: string;
  /** Null until the voice is known. */
  readonly speakerLabel: string | null;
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

/**
 * What is shown, the sentence being said in the last paragraph: `voices` by
 * speaker label where they are told apart, null elsewhere.
 */
export function liveParagraphs(
  segments: readonly TranscriptSegment[],
  voices: ReadonlyMap<string, Voice> | null,
  saying: Saying,
): readonly Paragraph[] {
  const written =
    voices === null
      ? paragraphsOf(segments)
      : groupTurns(segments, voices).map(
          (turn): Paragraph => ({
            key: turn.key,
            startMs: turn.startMs,
            indexes: turn.segments,
            voice: turn.voice,
          }),
        );
  if (saying.text === "") return written;
  const last = written.at(-1);
  if (voices === null) {
    // Nothing written yet: the words being said open the first paragraph.
    return last === undefined ? [{ key: 0, startMs: Date.now(), indexes: [] }] : written;
  }
  const voice = voiceOfLabel(voices, saying.speakerLabel);
  return voice.kind !== "unknown" && last?.voice !== undefined && sameVoice(last.voice, voice)
    ? written
    : [...written, { key: 0, startMs: null, indexes: [], voice }];
}

const scroller = () => document.getElementById("main");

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
}: {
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
}) {
  const paragraphs = useMemo(
    () => liveParagraphs(segments, voices, saying),
    [segments, voices, saying],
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
        {paragraphs.map((paragraph, at) => (
          <li
            key={paragraph.key}
            className={cn(
              "grid",
              voices === null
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
              {at === paragraphs.length - 1 && saying.text !== "" ? (
                <span aria-live="polite" className="chat-shimmer">
                  {saying.text}…
                </span>
              ) : null}
            </p>
          </li>
        ))}
      </ol>
      <div ref={end} aria-hidden className="h-xs" />
    </div>
  );
}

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
