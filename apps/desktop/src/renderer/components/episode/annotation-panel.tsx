import type { ContextAnnotation, ContextItem } from "@sondine/api";
import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { ImageIcon, VideoIcon, XIcon } from "@sondine/ui/icon";
import { useEffect, useRef, useState } from "react";
import { SAID_AROUND_MS } from "../../../shared/annotation";
import { m } from "../../paraglide/messages.js";
import { PlayButton } from "../player/play-button";
import { usePlayer, usePlayerState } from "../player/player-provider";
import type { PlayerSnapshot } from "../player/player-store";
import { wallAt } from "../player/player-time";
import {
  filmClock,
  filmPlace,
  filmSync,
  inkAt,
  markLabel,
  shownPiece,
  type SaidLine,
} from "./annotation-film";

// An annotation of a call in the conversation (ADR 065): its card in the
// Contexte tab, and the panel it opens there. The film follows the
// player's clock (play, pause, seek and speed are the player's, the sound is
// the conversation's); before its first frame it shows that frame, between
// two moments and after the last it holds the last frame of the moment
// before. Each moment's piece has a video of its own, loaded once and shown
// in turn, so passing from one moment to the next never empties the panel.
// The ink is drawn over it from the strokes, as Hex draws it. Under the film,
// the keyframes with what was said there (both tracks, by who said it), the
// marks by name and moment (« Cercle · 0:02 », a click seeks there), and what
// was said over the whole annotation; never Hex's coordinates, which agents
// read. Once the film has gone
// (7 days), the keyframes and the sheet stay.

/** What was said between two wall times, by who said it. */
export type SaidBetween = (fromMs: number, toMs: number) => readonly SaidLine[];

/** The card's thumbnail and words: the sheet, its length and its marks. */
export function AnnotationCard({
  annotation,
  time,
  onOpen,
  open,
}: {
  annotation: ContextAnnotation | null;
  /** Its time in the conversation (« 12:40 »). */
  time: string;
  onOpen: () => void;
  open: boolean;
}) {
  const thumbnail = annotation?.sheet ?? annotation?.keyframes[0]?.image ?? null;
  return (
    <button
      type="button"
      aria-label={m.context_annotation_open({ time })}
      aria-expanded={open}
      onClick={onOpen}
      className="flex flex-col overflow-hidden corner-s text-start focus-ring"
    >
      {thumbnail === null ? null : (
        <img
          src={thumbnail}
          alt=""
          className="block h-[6rem] w-auto max-w-[16rem] object-cover"
          draggable={false}
        />
      )}
      <span className="flex items-center gap-xxs px-s py-xs text-body-s">
        <VideoIcon className="shrink-0 text-cte-text-muted" />
        <span className="font-data tabular-nums">
          {annotation !== null && annotation.moments.length > 1
            ? m.context_annotation_moments({ count: annotation.moments.length })
            : filmClock(annotation?.durationMs ?? 0)}
        </span>
        {annotation === null || annotation.marks.length === 0 ? null : (
          <span className="text-body-xs text-cte-text-muted">
            · {m.context_annotation_marks({ count: annotation.marks.length })}
          </span>
        )}
      </span>
    </button>
  );
}

const wholeSnapshot = (snapshot: PlayerSnapshot) => snapshot;

/**
 * « Annotation · 0:07 · 3 marques »; a call's annotation of several moments, « Annotation ·
 * 5 moments · 9 marques ». No coordinates, few words.
 */
export function annotationHeading(annotation: ContextAnnotation | null): string {
  if (annotation === null) return m.context_annotation();
  const parts = [
    m.context_annotation(),
    annotation.moments.length > 1
      ? m.context_annotation_moments({ count: annotation.moments.length })
      : filmClock(annotation.durationMs),
  ];
  if (annotation.marks.length > 0) {
    parts.push(m.context_annotation_marks({ count: annotation.marks.length }));
  }
  return parts.join(" · ");
}

/** The panel an annotation's card opens, under the strip. */
export function AnnotationPanel({
  item,
  episodeId,
  time,
  said,
  onClose,
  onOpenImages,
  onRemove,
  removing,
}: {
  item: ContextItem;
  episodeId: number;
  /** Its time in the conversation (« 12:40 »). */
  time: string;
  said: SaidBetween;
  onClose: () => void;
  onOpenImages: () => void;
  onRemove: () => void;
  removing: boolean;
}) {
  const annotation = item.annotation;
  const startMs = item.atMs;
  const player = usePlayer();
  const snapshot = usePlayerState(wholeSnapshot);
  const timeline = snapshot.episodeId === episodeId ? snapshot.timeline : null;
  const playerMs = timeline === null ? 0 : wallAt(snapshot.seconds, timeline) - startMs;
  const playing = timeline !== null && snapshot.status === "playing";
  const videos = useRef<(HTMLVideoElement | null)[]>([]);
  const [tMs, setTMs] = useState(playerMs);
  const pieces = annotation?.pieces ?? [];
  const place = filmPlace(pieces, playerMs);
  const placeIndex = place.kind === "none" ? -1 : place.index;
  const shown = shownPiece(place);

  // The film follows the player: its piece shown, its place, its speed, playing or not; the
  // other pieces wait, paused.
  useEffect(() => {
    for (const [index, element] of videos.current.entries()) {
      if (element !== null && index !== shown) element.pause();
    }
    const element = videos.current[shown] ?? null;
    const piece = pieces[shown];
    if (element === null || piece === undefined) return;
    const want =
      place.kind === "piece"
        ? place.seconds
        : place.kind === "none"
          ? 0
          : Math.max(0, piece.durationMs / 1_000 - 0.05);
    const moving = playing && place.kind === "piece";
    const sync = filmSync({
      current: element.currentTime,
      want,
      seeking: element.seeking,
      playing: moving && !element.paused,
      rate: snapshot.rate,
    });
    if (sync.seekTo !== null) element.currentTime = sync.seekTo;
    element.playbackRate = sync.playbackRate;
    if (moving) void element.play().catch(() => undefined);
    else element.pause();
  });

  // The ink moves with the film's frames while it plays; otherwise with the player.
  useEffect(() => {
    if (!playing || place.kind !== "piece") {
      setTMs(playerMs);
      return;
    }
    const piece = pieces[placeIndex];
    let frame = 0;
    const tick = () => {
      const element = videos.current[placeIndex] ?? null;
      setTMs(
        element === null || piece === undefined || element.paused
          ? playerMs
          : piece.startMs + element.currentTime * 1_000,
      );
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, place.kind, placeIndex, playerMs, pieces]);

  const seek = (offsetMs: number) => {
    if (timeline === null) void player.play(episodeId, startMs + offsetMs);
    else player.seekToWall(startMs + offsetMs);
  };
  const durationMs = annotation?.durationMs ?? 0;
  const spoken = said(startMs, startMs + durationMs);
  return (
    <section
      aria-label={m.context_annotation_open({ time })}
      className="flex flex-col gap-m corner-m bg-neutral-2 p-m"
    >
      <header className="flex items-center gap-s">
        <VideoIcon className="shrink-0 text-cte-text-muted" />
        <h3 className="min-w-0 flex-1 truncate text-body-s font-medium">
          {annotationHeading(annotation)}
        </h3>
        {annotation?.sheet == null ? null : (
          <Button variant="ghost" onClick={onOpenImages}>
            <ImageIcon />
            {m.context_annotation_images()}
          </Button>
        )}
        <Button variant="ghost" isPending={removing} onClick={onRemove}>
          {m.context_annotation_remove()}
        </Button>
        <Button
          variant="ghost"
          size="icon-s"
          aria-label={m.context_annotation_close()}
          onClick={onClose}
        >
          <XIcon />
        </Button>
      </header>
      {annotation === null ? (
        <p className="text-body-s text-cte-text-muted">{m.context_annotation_unreadable()}</p>
      ) : (
        <>
          <div
            className="relative w-full max-w-[48rem] overflow-hidden corner-s bg-neutral-10"
            style={{ aspectRatio: pieces[shown]?.aspect ?? annotation.aspect }}
          >
            {pieces.length === 0 ? (
              annotation.sheet === null ? null : (
                <img
                  src={annotation.sheet}
                  alt=""
                  className="absolute inset-0 size-full object-contain"
                  draggable={false}
                />
              )
            ) : (
              <>
                {pieces.map((piece, index) => (
                  <video
                    key={piece.url}
                    ref={(element) => {
                      videos.current[index] = element;
                    }}
                    src={piece.url}
                    muted
                    playsInline
                    preload={index === shown ? "auto" : "metadata"}
                    aria-hidden={index !== shown}
                    className={cn(
                      "absolute inset-0 size-full object-fill",
                      index === shown ? "visible" : "invisible",
                    )}
                  />
                ))}
                <svg
                  aria-hidden
                  viewBox="0 0 10000 10000"
                  preserveAspectRatio="none"
                  className="pointer-events-none absolute inset-0 size-full text-cte-danger"
                >
                  {inkAt(annotation.strokes, tMs).map((ink, index) => (
                    <path
                      key={index}
                      d={ink.path}
                      opacity={ink.opacity}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={3}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                </svg>
              </>
            )}
          </div>
          {annotation.filmExpired ? (
            <p className="text-body-xs text-cte-text-muted">
              {m.context_annotation_film_expired()}
            </p>
          ) : (
            <div className="flex items-center gap-s">
              <PlayButton episodeId={episodeId} label={time} />
              <span className="font-data text-body-s tabular-nums text-cte-text-muted">
                {filmClock(Math.min(Math.max(playerMs, 0), durationMs))} / {filmClock(durationMs)}
              </span>
            </div>
          )}
          {annotation.keyframes.length === 0 ? null : (
            <div className="flex flex-col gap-xs">
              <h4 className="text-body-xs text-cte-text-muted">
                {m.context_annotation_keyframes()}
              </h4>
              <ol className="flex flex-wrap gap-s">
                {annotation.keyframes.map((keyframe) => (
                  <li key={keyframe.index} className="flex max-w-[14rem] flex-col gap-xxs">
                    <button
                      type="button"
                      aria-label={m.context_annotation_keyframe({
                        index: keyframe.index,
                        time: filmClock(keyframe.tMs),
                      })}
                      onClick={() => seek(keyframe.tMs)}
                      className="flex flex-col overflow-hidden corner-s text-start focus-ring control-hover:text-cte-text"
                    >
                      {keyframe.image === null ? null : (
                        <img
                          src={keyframe.image}
                          alt=""
                          className="block h-[6rem] w-auto object-cover"
                          draggable={false}
                        />
                      )}
                      <span className="font-data text-body-xs tabular-nums text-cte-text-muted">
                        #{keyframe.index} · {filmClock(keyframe.tMs)}
                      </span>
                    </button>
                    <SaidLines
                      lines={said(
                        startMs + keyframe.tMs - SAID_AROUND_MS,
                        startMs + keyframe.tMs + SAID_AROUND_MS,
                      )}
                      fallback={keyframe.said}
                      compact
                    />
                  </li>
                ))}
              </ol>
            </div>
          )}
          {annotation.marks.length === 0 ? null : (
            <ul className="flex flex-wrap gap-xs">
              {annotation.marks.map((mark, index) => (
                <li key={index}>
                  <button
                    type="button"
                    aria-label={m.context_annotation_mark_seek({
                      mark: markLabel[mark.shape](),
                      time: filmClock(mark.tMs),
                    })}
                    onClick={() => seek(mark.tMs)}
                    className="corner-xs bg-neutral-3 px-xs text-body-xs focus-ring control-hover:text-cte-text"
                  >
                    {markLabel[mark.shape]()} ·{" "}
                    <span className="font-data tabular-nums">{filmClock(mark.tMs)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-col gap-xs">
            <h4 className="text-body-xs text-cte-text-muted">{m.context_annotation_said()}</h4>
            {spoken.length === 0 ? (
              <p className="text-body-s text-cte-text-muted">
                {m.context_annotation_nothing_said()}
              </p>
            ) : (
              <SaidLines lines={spoken} fallback={null} />
            )}
          </div>
        </>
      )}
    </section>
  );
}

function SaidLines({
  lines,
  fallback,
  compact = false,
}: {
  lines: readonly SaidLine[];
  /** What the helper heard, while the transcript has nothing there yet. */
  fallback: string | null;
  compact?: boolean;
}) {
  if (lines.length === 0) {
    return fallback === null ? null : (
      <p className={cn("text-cte-text-muted", compact ? "text-body-xs" : "text-body-s")}>
        « {fallback} »
      </p>
    );
  }
  return (
    <ul className={cn("flex flex-col gap-xxs", compact ? "text-body-xs" : "text-body-s")}>
      {lines.map((line) => (
        <li key={`${line.startMs}:${line.who}`}>
          {m.context_annotation_said_line({ who: line.who, text: line.text })}
        </li>
      ))}
    </ul>
  );
}
