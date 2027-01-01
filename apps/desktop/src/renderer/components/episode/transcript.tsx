import type {
  ContextItem,
  EpisodeApp,
  EpisodeDetail,
  EpisodeSpeaker,
  TranscriptSegment,
} from "@sondine/api";
import { cn } from "@sondine/ui";
import { Button, buttonVariants } from "@sondine/ui/components/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "@sondine/ui/components/menu";
import { useToastManager } from "@sondine/ui/components/toast";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronUpIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  FilePlusIcon,
  PenIcon,
  PinIcon,
  PlayIcon,
  ScissorsIcon,
  TrashIcon,
  XIcon,
} from "@sondine/ui/icon";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  createContext,
  memo,
  use,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { isEditorInteraction } from "../../graphical/interaction-boundary";
import { currentMatchClassName, highlightParts, matchClassName } from "../../lib/highlight";
import { clock, voiceName } from "../../lib/labels";
import { formatOffset } from "../../lib/time";
import { voicesByLabel, type Voice } from "../../lib/voices";
import { m } from "../../paraglide/messages.js";
import { pinsBySentence } from "./annotation-film";
import { useShortcut } from "../../shortcuts/shortcuts-provider";
import { usePlayer, usePlayerState } from "../player/player-provider";
import { AppIcon } from "../shell/app-icon";
import { ScrollEnds, type ScrollEnd } from "../shell/scroll-ends";
import type { PlayerSnapshot } from "../player/player-store";
import { segmentAt, stepSegment, wallAt } from "../player/player-time";
import type { SearchScreenSearch } from "../../routes/search-params";
import {
  groupTurns,
  inSpan,
  matchingSegments,
  mayFollow,
  passageSpan,
  stepMatch,
  type PassageRange,
  type TranscriptTurn,
} from "./transcript-view";
import {
  carriesContext,
  ContextAddPopover,
  contextName,
  typingIn,
  type useContextAdd,
} from "./context-strip";
import { useDeleteEpisode } from "./episode-menu";
import { LiveText } from "./live-text";
import type { Saying } from "./live-view";
import { scrollBehavior } from "../../lib/scroll-behavior";
import { holdInPlace } from "./arrival-hold";
import { askToShowContext } from "./context-focus";
import { EpisodeAppIcon, PageMark } from "../shell/app-icon";
import { siteMark } from "../../lib/site-mark";
import { opensEditor, wordRange, type TextRange } from "./quick-edit";
import { SegmentEditor, type EditEnd } from "./segment-editor";
import { VoiceName, VoiceNameStandIn } from "./voice-name";
import { VoiceAvatar } from "./voice-badge";

// The transcript as speaker turns, the app in front on the Mac by a turn
// where it changes (ADR 022). Each segment is a button that plays from its
// start; the one playing is highlighted from the player's time updates,
// and the view scrolls to it only while the user has not scrolled for a few
// seconds. ↑/↓ go to the previous or next segment; Space on a segment plays
// or pauses. With a search, its matches are marked and stepped through. A
// double-click on a sentence of the final transcript, or « Corriger » in its
// menu, opens it for correction in its place; the double-clicked word stays
// selected in the field, so typing replaces it (the first click of the two
// still plays from there, to hear it while correcting). « Séparer ici »
// starts a new episode there (merging the two joins them again).
// Sentences are chosen for deletion by the trash, by selecting text over
// several of them (within one, a selection is left for copying), or by ⌫ on a
// selection or a sentence; ⇧-click extends the choice, the bar takes it to the
// start or the end, and one confirmation erases it for good (the whole
// recording when every sentence is chosen).

/** The scroll container of every screen (app-shell). */
const scroller = () => document.getElementById("main");

function isInView(element: HTMLElement): boolean {
  const container = scroller();
  if (container === null) return true;
  const box = element.getBoundingClientRect();
  const view = container.getBoundingClientRect();
  return box.top >= view.top && box.bottom <= view.bottom;
}

const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End"]);

/** Sentences chosen for deletion: ⇧-click extends them from the anchor, the first one chosen. */
interface Choice extends PassageRange {
  readonly anchor: number;
}

interface Passage extends Choice {
  /**
   * Chosen on purpose (trash, ⌫, ⇧-click, the bar). A passage only read from
   * a text selection ends when the selection does.
   */
  readonly held: boolean;
}

/** The sentences a text selection reaches by a character at least; null without one. */
function selectedSentences(buttons: ReadonlyMap<number, HTMLElement>): Choice | null {
  const selection = window.getSelection();
  if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const touched = [...buttons]
    .filter(([, button]) => {
      if (!range.intersectsNode(button)) return false;
      const part = document.createRange();
      part.selectNodeContents(button);
      if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) {
        part.setStart(range.startContainer, range.startOffset);
      }
      if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) {
        part.setEnd(range.endContainer, range.endOffset);
      }
      return part.toString().trim() !== "";
    })
    .map(([index]) => index);
  if (touched.length === 0) return null;
  const from = Math.min(...touched);
  const to = Math.max(...touched);
  // ⇧-click then extends from where the selection started, as text does.
  const backward =
    selection.anchorNode !== range.startContainer || selection.anchorOffset !== range.startOffset;
  return { anchor: backward ? to : from, from, to };
}

/** The sentence with the keyboard focus, as a choice of one. */
function focusedSentence(buttons: ReadonlyMap<number, HTMLElement>): Choice | null {
  for (const [index, button] of buttons) {
    if (button === document.activeElement) return { anchor: index, from: index, to: index };
  }
  return null;
}

/** A sentence open for correction, by index, and the word a double-click chose in it. */
interface Editing {
  readonly index: number;
  readonly selection: TextRange | null;
}

/** Where the text selection lies in a sentence's text, in characters; null outside it. */
function selectionInText(text: Element): { start: number; end: number } | null {
  const selection = window.getSelection();
  if (selection === null || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!text.contains(range.startContainer) || !text.contains(range.endContainer)) return null;
  const before = document.createRange();
  before.selectNodeContents(text);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  return { start, end: start + range.toString().length };
}

/** Whether the text selection reaches into an element (a click that ends one is for copying). */
function selectionIn(element: HTMLElement): boolean {
  const selection = window.getSelection();
  return selection !== null && !selection.isCollapsed && selection.containsNode(element, true);
}

export function Transcript({
  detail,
  adding,
  onDropped,
  q,
  results,
  initialWallMs,
  onCloseSearch,
  onEpisodeDeleted,
  saying,
}: {
  detail: EpisodeDetail;
  /** Adding context: « Ajouter du contexte ici », and drops on a sentence (ADR 024). */
  adding: ReturnType<typeof useContextAdd>;
  /** A drop on a sentence ended the page's drag. */
  onDropped: () => void;
  q: string | undefined;
  /** The search screen's state, for « Résultats » in the match bar. */
  results: SearchScreenSearch;
  /** Where the user arrived (a search hit's time): shown first. */
  initialWallMs: number | undefined;
  onCloseSearch: () => void;
  /** A deleted passage held everything said: the recording is gone. */
  onEpisodeDeleted: () => void;
  /** What is being said now in an ongoing conversation, not yet a sentence. */
  saying: Saying;
}) {
  const player = usePlayer();
  const episodeId = detail.episode.id;
  const segments = detail.segments;
  const voices = useMemo(() => voicesByLabel(detail.speakers), [detail.speakers]);
  const turns = useMemo(() => groupTurns(segments, voices, { byApp: true }), [segments, voices]);
  // Media and dictations are never named (ADR 012): their turns show where they came from.
  const { episode } = detail;
  // Kept between renders: every turn row is memoized on it (a long call has thousands).
  const unnamed =
    !detail.recognized && (episode.context === "media" || episode.context === "dictation");
  const source = useMemo(
    () =>
      !unnamed ? null : siteMark(episode.page) === null ? (
        <EpisodeAppIcon episode={episode} className="size-full" />
      ) : (
        <PageMark page={episode.page} tile className="size-full" />
      ),
    [unnamed, episode],
  );
  const matches = useMemo(() => matchingSegments(segments), [segments]);
  /** The context pinned to each sentence, by segment id; an annotation on every sentence it filmed. */
  const pinned = useMemo(
    () => pinsBySentence(detail.context, detail.segments),
    [detail.context, detail.segments],
  );
  const [matchPosition, setMatchPosition] = useState(-1);
  /** The segment being corrected; playback stops being followed meanwhile. */
  const [editing, setEditing] = useState<Editing | null>(null);
  const runId = detail.analysis?.runId;
  const editTarget = useMemo(
    () => (runId === undefined ? null : { episodeId, runId }),
    [episodeId, runId],
  );
  const split = useSplit();
  const openPage = useMutation(orpc.episodes.openPage.mutationOptions());
  const [passage, setPassage] = useState<Passage | null>(null);
  const removePassage = useDeletePassage(
    episodeId,
    () => {
      setPassage(null);
    },
    onEpisodeDeleted,
  );
  const removeEpisode = useDeleteEpisode(episodeId, onEpisodeDeleted);
  // A new transcript (or this one, shorter) ends the choice.
  useEffect(() => setPassage(null), [segments]);
  const choose = (index: number, extend: boolean) =>
    setPassage((current) =>
      current !== null && extend
        ? {
            anchor: current.anchor,
            from: Math.min(current.anchor, index),
            to: Math.max(current.anchor, index),
            held: true,
          }
        : { anchor: index, from: index, to: index, held: true },
    );
  const buttons = useRef(new Map<number, HTMLElement>());
  const bar = useRef<HTMLDivElement>(null);
  const barCancel = useRef<HTMLButtonElement>(null);
  /** Chosen from the keyboard: the bar takes the focus, on « Annuler ». */
  const focusBar = () => requestAnimationFrame(() => barCancel.current?.focus());
  /** Cancelled from the bar's focus: back to the sentence the passage started from. */
  const cancelPassage = () => {
    const anchor = passage?.anchor;
    if (anchor !== undefined && bar.current?.contains(document.activeElement)) {
      buttons.current.get(anchor)?.focus({ preventScroll: true });
    }
    setPassage(null);
  };
  useEffect(() => {
    if (passage === null) return;
    const cancel = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") cancelPassage();
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [passage]);

  const deletable = detail.episode.state === "closed";
  /** A ⇧-click on a sentence extended the passage during this press. */
  const extendedByClick = useRef(false);
  // Text selected over several sentences chooses them, read once the mouse is
  // released; within one sentence it is left alone. Such a choice ends with
  // its selection, unless the user takes it up in the bar.
  useEffect(() => {
    if (!deletable) return;
    /** The selection moved during this press: a drag, a double-click, a ⇧-click. */
    let moved = false;
    const pressed = () => {
      moved = false;
      extendedByClick.current = false;
    };
    const changed = () => {
      moved = true;
      if (window.getSelection()?.isCollapsed ?? true) {
        setPassage((current) => (current?.held === false ? null : current));
      }
    };
    const released = () => {
      if (!moved) return;
      // After the browser's own release and the click: a click inside a
      // selection collapses it, a ⇧-click on a sentence extends the passage itself.
      setTimeout(() => {
        if (extendedByClick.current) return;
        const chosen = selectedSentences(buttons.current);
        if (chosen === null || chosen.from === chosen.to) return;
        setPassage({ ...chosen, held: false });
      });
    };
    document.addEventListener("mousedown", pressed);
    document.addEventListener("selectionchange", changed);
    document.addEventListener("mouseup", released);
    return () => {
      document.removeEventListener("mousedown", pressed);
      document.removeEventListener("selectionchange", changed);
      document.removeEventListener("mouseup", released);
    };
  }, [deletable]);
  // ⌫ chooses the sentences selected, or the one with the focus; the bar still confirms.
  useEffect(() => {
    if (!deletable) return;
    const erase = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Backspace" && event.key !== "Delete") return;
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.shiftKey || typingIn(event.target) || isEditorInteraction(event)) return;
      const chosen = selectedSentences(buttons.current) ?? focusedSentence(buttons.current);
      if (chosen === null) return;
      event.preventDefault();
      setPassage({ ...chosen, held: true });
      focusBar();
    };
    window.addEventListener("keydown", erase);
    return () => window.removeEventListener("keydown", erase);
  }, [deletable]);

  const playingIndex = usePlayerState(
    useCallback(
      (snapshot: PlayerSnapshot) =>
        snapshot.episodeId === episodeId &&
        snapshot.timeline !== null &&
        snapshot.status !== "error"
          ? segmentAt(segments, wallAt(snapshot.seconds, snapshot.timeline))
          : -1,
      [episodeId, segments],
    ),
  );

  const lastUserScroll = useRef<number | null>(null);
  /**
   * Ends the hold on the sentence arrived at (arrival-hold.ts), while one
   * lasts. Not on unmount, which React's development mode plays right after
   * the arrival: a page gone has no sentence left to hold, and the hold ends
   * by itself.
   */
  const releaseArrival = useRef<(() => void) | null>(null);
  const release = useCallback(() => {
    releaseArrival.current?.();
    releaseArrival.current = null;
  }, []);
  /** Brings a segment into view. */
  const scrollTo = useCallback(
    (
      index: number,
      { focus = false, instant = false }: { focus?: boolean; instant?: boolean } = {},
    ) => {
      const button = buttons.current.get(index);
      if (button === undefined) return;
      const scrolls = !isInView(button);
      // Another place brought into view takes over from the arrival; the follow
      // of the sentence arrived at, already in view, does not.
      if (scrolls) {
        release();
        button.scrollIntoView({ block: "center", behavior: instant ? "auto" : scrollBehavior() });
      }
      if (focus) button.focus({ preventScroll: true });
    },
    [release],
  );
  /** Arriving at a segment: brought into view, and held in sight while the page settles. */
  const arriveAt = useCallback(
    (index: number) => {
      scrollTo(index, { instant: true });
      const container = scroller();
      // Already in view (the follow of playback may have brought it), it is held all the same.
      if (container === null || !buttons.current.has(index)) return;
      releaseArrival.current = holdInPlace(container, () => buttons.current.get(index), {
        observed: [container, ...container.children],
      });
    },
    [scrollTo],
  );

  // The user scrolling takes over from following playback for a few seconds.
  useEffect(() => {
    const container = scroller();
    if (container === null) return;
    const scrolled = () => {
      lastUserScroll.current = Date.now();
    };
    const keyScrolled = (event: globalThis.KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key)) scrolled();
    };
    container.addEventListener("wheel", scrolled, { passive: true });
    container.addEventListener("touchmove", scrolled, { passive: true });
    container.addEventListener("keydown", keyScrolled);
    // Dragging the scrollbar: a press on the container itself, not on its content.
    const pressed = (event: PointerEvent) => {
      if (event.target === container) scrolled();
    };
    container.addEventListener("pointerdown", pressed);
    return () => {
      container.removeEventListener("wheel", scrolled);
      container.removeEventListener("touchmove", scrolled);
      container.removeEventListener("keydown", keyScrolled);
      container.removeEventListener("pointerdown", pressed);
    };
  }, []);

  // Follow the segment playing, unless the user is reading elsewhere.
  useEffect(() => {
    if (editing !== null) return;
    if (playingIndex >= 0 && mayFollow(Date.now(), lastUserScroll.current)) scrollTo(playingIndex);
  }, [playingIndex, scrollTo, editing]);

  /**
   * To the top or the bottom (scroll-ends.tsx): the user's own scroll, so
   * playback is not followed back at once and the arrival's hold ends; from
   * the keyboard, the focus goes to the first or the last sentence.
   */
  const jumped = (end: ScrollEnd, keyboard: boolean) => {
    lastUserScroll.current = Date.now();
    release();
    if (keyboard) {
      buttons.current.get(end === "top" ? 0 : segments.length - 1)?.focus({ preventScroll: true });
    }
  };

  const endEditing = (index: number, end: EditEnd) => {
    setEditing(null);
    // Back on the segment after Enter or Escape; a click elsewhere keeps its own focus.
    if (end === "key") requestAnimationFrame(() => buttons.current.get(index)?.focus());
  };

  // On arrival: the segment at the hit's time, or the first match.
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current || segments.length === 0) return;
    arrived.current = true;
    if (initialWallMs !== undefined) {
      const index = segmentAt(segments, initialWallMs);
      const target = index >= 0 ? index : stepSegment(segments, initialWallMs, 1);
      if (target >= 0) arriveAt(target);
      const position = matches.indexOf(target);
      if (position >= 0) setMatchPosition(position);
    } else if (matches[0] !== undefined) {
      setMatchPosition(0);
      arriveAt(matches[0]);
    }
  }, [segments, matches, initialWallMs, arriveAt]);

  /** A click or Enter plays from the segment; ↑/↓ while paused only move there. */
  const goToSegment = (index: number, play: boolean) => {
    const segment = segments[index];
    if (segment === undefined) return;
    if (play || player.getSnapshot().episodeId !== episodeId)
      void player.play(episodeId, segment.startMs);
    else player.seekToWall(segment.startMs);
    lastUserScroll.current = null;
    release();
    scrollTo(index);
  };

  const step = (direction: -1 | 1) => {
    const snapshot = player.getSnapshot();
    const loaded = snapshot.episodeId === episodeId && snapshot.timeline !== null;
    const playing = snapshot.status === "playing" || snapshot.status === "loading";
    const index = loaded
      ? stepSegment(segments, wallAt(snapshot.seconds, snapshot.timeline), direction)
      : direction === 1
        ? 0
        : -1;
    if (index >= 0) goToSegment(index, playing);
  };
  useShortcut("player.previous", () => step(-1), { enabled: segments.length > 0 });
  useShortcut("player.next", () => step(1), { enabled: segments.length > 0 });

  const stepToMatch = (direction: -1 | 1) => {
    const next = stepMatch(matchPosition, matches.length, direction);
    setMatchPosition(next);
    const index = matches[next];
    if (index !== undefined) {
      lastUserScroll.current = Date.now();
      release();
      scrollTo(index, { focus: true });
    }
  };

  const onSegmentKey = (event: KeyboardEvent<HTMLElement>, index: number) => {
    if (event.key !== " " || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey)
      return;
    // Space plays or pauses, as everywhere else; Enter plays from the segment.
    event.preventDefault();
    if (player.getSnapshot().episodeId === episodeId) player.toggle();
    else goToSegment(index, true);
  };

  const episodeStart = detail.episode.startedAtMs;
  const currentMatch = matches[matchPosition] ?? -1;
  // What « Supprimer » takes: every sentence said during the passage's span.
  const span = useMemo(
    () => (passage === null ? null : passageSpan(segments, passage)),
    [segments, passage],
  );
  const taken = span === null ? 0 : segments.filter((segment) => inSpan(segment, span)).length;
  const whole = taken > 0 && taken === segments.length;
  // A phone recording or an imported file stays whole (ADR 032).
  const splittable =
    detail.episode.state === "closed" && !detail.tracks.some((track) => track.kind === "phone");
  // Every row calls back through one object that never changes, so a row
  // renders again only when what it shows changes (ADR 037: a long call
  // scrolls smoothly), never on the screen's other updates.
  const handlers = {
    play(index: number, event: MouseEvent<HTMLElement>) {
      if (passage !== null && event.shiftKey) {
        extendedByClick.current = true;
        choose(index, true);
      } else if (!selectionIn(event.currentTarget)) {
        goToSegment(index, true);
      }
    },
    key: onSegmentKey,
    register(index: number, button: HTMLElement | null) {
      if (button === null) buttons.current.delete(index);
      else buttons.current.set(index, button);
    },
    edit: (index: number) => setEditing({ index, selection: null }),
    quickEdit(index: number, event: MouseEvent<HTMLElement>) {
      const segment = segments[index];
      if (segment === undefined || !opensEditor(event, editTarget !== null, passage !== null))
        return;
      const text = event.currentTarget.querySelector("[data-segment-text]");
      const chosen = text === null ? null : selectionInText(text);
      setEditing({
        index,
        selection: chosen === null ? null : wordRange(segment.text, chosen.start, chosen.end),
      });
    },
    endEdit: endEditing,
    playFrom: (index: number) => goToSegment(index, true),
    split: (atMs: number) => split.mutate({ episodeId, atMs }),
    openPage: (segmentId: number) => openPage.mutate({ episodeId, segmentId }),
    remove(index: number, extend: boolean) {
      choose(index, extend);
      focusBar();
    },
    drop(event: DragEvent<HTMLDivElement>, segmentId: number) {
      onDropped();
      adding.drop(event, segmentId);
    },
  };
  const latest = useRef(handlers);
  useLayoutEffect(() => {
    latest.current = handlers;
  });
  const actions = useMemo<RowActions>(
    () => ({
      play: (index, event) => latest.current.play(index, event),
      key: (event, index) => latest.current.key(event, index),
      register: (index, button) => latest.current.register(index, button),
      edit: (index) => latest.current.edit(index),
      quickEdit: (index, event) => latest.current.quickEdit(index, event),
      endEdit: (index, end) => latest.current.endEdit(index, end),
      playFrom: (index) => latest.current.playFrom(index),
      split: (atMs) => latest.current.split(atMs),
      openPage: (segmentId) => latest.current.openPage(segmentId),
      remove: (index, extend) => latest.current.remove(index, extend),
      drop: (event, segmentId) => latest.current.drop(event, segmentId),
    }),
    [],
  );
  const splitPendingAt = split.isPending ? split.variables.atMs : null;
  const liveText = detail.episode.live || (detail.episode.state === "open" && saying.text !== "");
  return (
    <AddingContext value={adding}>
      {/* The text, and beside it a column of its own for the jumps to either end. */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-s">
        <div className="flex min-w-0 flex-col gap-l">
          {q === undefined ? null : (
            <MatchBar
              q={q}
              results={results}
              count={matches.length}
              position={matchPosition}
              onStep={stepToMatch}
              onClose={onCloseSearch}
            />
          )}
          {liveText ? (
            <LiveText
              segments={segments}
              episodeStart={episodeStart}
              playing={playingIndex}
              currentMatch={currentMatch}
              voices={detail.speakers.length === 0 ? null : voices}
              saying={saying}
              ongoing={detail.episode.state === "open"}
              register={actions.register}
              onPlay={actions.play}
              onKey={(event, index) => actions.key(event, index)}
            />
          ) : turns.length === 0 ? null : (
            <ol
              aria-label={m.episode_transcript()}
              // The page has Today's width; the text keeps a reading measure (Téo, 2026-12-02).
              className="flex max-w-[52rem] flex-col gap-m"
              // Selected text is for choosing and copying: dragged, it would pin itself as context.
              onDragStart={(event) => event.preventDefault()}
            >
              {turns.map((turn) => {
                const within = (index: number) => (turn.segments.includes(index) ? index : -1);
                const first = segments[turn.segments[0] ?? -1];
                const last = segments[turn.segments.at(-1) ?? -1];
                const chosenSpan =
                  span !== null &&
                  first !== undefined &&
                  last !== undefined &&
                  first.startMs < span.endMs &&
                  turn.segments.some((index) => {
                    const segment = segments[index];
                    return segment !== undefined && inSpan(segment, span);
                  })
                    ? span
                    : null;
                return (
                  <TurnRow
                    key={turn.key}
                    turn={turn}
                    segments={segments}
                    speaker={speakerOf(detail, turn)}
                    runId={detail.recognized ? (runId ?? null) : null}
                    source={source}
                    episodeId={episodeId}
                    episodeStart={episodeStart}
                    playing={within(playingIndex)}
                    currentMatch={within(currentMatch)}
                    span={chosenSpan}
                    editing={editing !== null && within(editing.index) >= 0 ? editing : null}
                    editTarget={editTarget}
                    pinned={pinned}
                    deletable={deletable}
                    splittable={splittable}
                    splitPendingAt={splitPendingAt}
                    actions={actions}
                  />
                );
              })}
            </ol>
          )}
          {passage === null || span === null ? null : (
            <PassageBar
              ref={bar}
              cancelRef={barCancel}
              count={taken}
              whole={whole}
              from={formatOffset(span.startMs - episodeStart)}
              to={formatOffset(span.endMs - episodeStart)}
              onFromStart={
                passage.from > 0 && !whole
                  ? () => setPassage((current) => current && { ...current, from: 0, held: true })
                  : undefined
              }
              onToEnd={
                passage.to < segments.length - 1 && !whole
                  ? () =>
                      setPassage(
                        (current) => current && { ...current, to: segments.length - 1, held: true },
                      )
                  : undefined
              }
              pending={removePassage.isPending || removeEpisode.isPending}
              error={removePassage.error ?? removeEpisode.error}
              onHold={() => setPassage((current) => current && { ...current, held: true })}
              onCancel={cancelPassage}
              onDelete={() =>
                whole
                  ? removeEpisode.mutate({ episodeId })
                  : removePassage.mutate({ episodeId, fromMs: span.startMs, toMs: span.endMs })
              }
            />
          )}
        </div>
        {segments.length === 0 && saying.text === "" ? null : (
          <ScrollEnds live={liveText && detail.episode.state === "open"} onJump={jumped} />
        )}
      </div>
    </AddingContext>
  );
}

/**
 * The passage chosen: how many sentences and when, why it is final, taking it
 * to the start or the end, and the one confirmation. Every sentence chosen
 * reads as the recording's own deletion.
 */
function PassageBar({
  ref,
  cancelRef,
  count,
  whole,
  from,
  to,
  onFromStart,
  onToEnd,
  pending,
  error,
  onHold,
  onCancel,
  onDelete,
}: {
  ref: RefObject<HTMLDivElement | null>;
  /** « Annuler », focused when the keyboard chose the passage. */
  cancelRef: RefObject<HTMLButtonElement | null>;
  count: number;
  whole: boolean;
  /** Offsets into the recording, as the transcript shows them. */
  from: string;
  to: string;
  /** Absent when the passage already starts or ends there. */
  onFromStart: (() => void) | undefined;
  onToEnd: (() => void) | undefined;
  pending: boolean;
  error: Error | null;
  /** The user touched the bar: the choice no longer follows the text selection. */
  onHold: () => void;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const title = whole
    ? m.episode_delete_title()
    : count === 1
      ? m.passage_confirm_one()
      : m.passage_confirm_many({ count });
  const explanation = useId();
  return (
    <div
      ref={ref}
      className="sticky -bottom-xl z-10 -mb-l bg-cte-canvas pt-xs pb-xl"
      onPointerDownCapture={onHold}
    >
      <div
        role="alertdialog"
        aria-label={title}
        aria-describedby={explanation}
        className="flex flex-wrap items-center gap-s corner-m bg-neutral-2 py-xs ps-m pe-xs shadow-m"
      >
        {/* The text keeps a readable width; the buttons go under it in a narrow window. */}
        <div className="flex min-w-0 grow basis-[16rem] flex-col">
          <p className="font-body font-medium">{title}</p>
          <p id={explanation} className="text-body-s text-cte-text-muted">
            {whole ? m.episode_delete_description() : m.passage_explain({ from, to })}
          </p>
          {error === null ? null : (
            <p role="alert" className="text-body-s text-error">
              {errorMessage(error)}
            </p>
          )}
        </div>
        <div className="ms-auto flex flex-wrap justify-end gap-s">
          {onFromStart === undefined ? null : (
            <Button variant="ghost" onClick={onFromStart}>
              {m.passage_from_start()}
            </Button>
          )}
          {onToEnd === undefined ? null : (
            <Button variant="ghost" onClick={onToEnd}>
              {m.passage_to_end()}
            </Button>
          )}
          <Button ref={cancelRef} variant="ghost" onClick={onCancel}>
            {m.cancel()}
          </Button>
          <Button variant="danger" isPending={pending} onClick={onDelete}>
            {m.passage_delete()}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** « Supprimer » : the passage goes for good; the window reads again what is left. */
function useDeletePassage(episodeId: number, onDone: () => void, onEpisodeDeleted: () => void) {
  const queryClient = useQueryClient();
  const toasts = useToastManager();
  const player = usePlayer();
  return useMutation(
    orpc.episodes.deletePassage.mutationOptions({
      onSuccess: async (result) => {
        // Its audio may be in the player's buffer: nothing more of it plays.
        if (player.getSnapshot().episodeId === episodeId) void player.revalidate();
        onDone();
        toasts.add({ title: m.passage_deleted() });
        if (result.episodeDeleted) {
          queryClient.removeQueries({ queryKey: orpc.episodes.get.key() });
          onEpisodeDeleted();
        }
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: orpc.episodes.key() }),
          queryClient.invalidateQueries({ queryKey: orpc.search.key() }),
          queryClient.invalidateQueries({ queryKey: orpc.people.key() }),
        ]);
      },
    }),
  );
}

/**
 * A segment's paperclip and « ⋯ », shown while the pointer is over it or one
 * has focus: the size of the sentence's first line (Téo, 2026-11-29: they read
 * too small), inside the row's fill.
 */
const segmentAction =
  "shrink-0 p-xs text-cte-text-muted opacity-0 group-hover/segment:opacity-100 focus-visible:opacity-100 control-hover:bg-neutral-4";

/** « Séparer ici »: the episode ends before the segment, a new one starts with it. */
function useSplit() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toasts = useToastManager();
  return useMutation(
    orpc.episodes.split.mutationOptions({
      onSuccess: async (result) => {
        toasts.add({
          title: m.episode_split_done(),
          actionProps: {
            children: m.episode_split_open(),
            onClick: () =>
              void navigate({ to: "/episode/$id", params: { id: String(result.newEpisodeId) } }),
          },
        });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: orpc.episodes.key() }),
          queryClient.invalidateQueries({ queryKey: orpc.search.key() }),
        ]);
      },
      onError: (error) => toasts.add({ title: errorMessage(error) }),
    }),
  );
}

/** Brings a pinned item's entry in the « Contexte » strip into view. */
/** A pin's item, in the Context tab: the page opens the tab, then the entry (episode-tabs.tsx). */
function showContextItem(itemId: number | undefined) {
  if (itemId !== undefined) askToShowContext(itemId);
}

function SegmentButton({
  segment,
  playing,
  currentMatch,
  chosen,
  offset,
  register,
  onPlay,
  onDoubleClick,
  onKeyDown,
}: {
  segment: TranscriptSegment;
  playing: boolean;
  currentMatch: boolean;
  /** In the passage chosen for deletion. */
  chosen: boolean;
  offset: string;
  register: (button: HTMLButtonElement | null) => void;
  onPlay: (event: MouseEvent<HTMLButtonElement>) => void;
  onDoubleClick: (event: MouseEvent<HTMLButtonElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      ref={register}
      data-segment-id={segment.id}
      type="button"
      aria-current={playing ? "time" : undefined}
      aria-description={
        segment.edited
          ? `${m.episode_segment_play({ time: offset })} · ${m.episode_segment_edited()}`
          : m.episode_segment_play({ time: offset })
      }
      onClick={onPlay}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
      className={cn(
        // Its text selects like text (a button's would not), for copying and choosing.
        // The fill under the pointer is the row's, so it holds the sentence's buttons too.
        "min-w-0 flex-1 corner-s text-left select-text",
        "font-body font-regular text-body-m text-cte-text",
        "transition-[background-color] duration-motion ease-motion motion-reduce:transition-none",
        "focus-ring",
        chosen &&
          "bg-error-transparent line-through decoration-error control-hover:bg-error-transparent",
      )}
    >
      {/* The padding is the text's: a drag that starts there selects too. */}
      <span data-segment-text className="block px-xs py-xxs">
        {highlightParts(segment.text, segment.highlights).map((part, index) =>
          part.match ? (
            <mark
              key={index}
              className={cn("font-medium", currentMatch ? currentMatchClassName : matchClassName)}
            >
              {part.text}
            </mark>
          ) : (
            <span key={index}>{part.text}</span>
          ),
        )}
      </span>
    </button>
  );
}

function MatchBar({
  q,
  results,
  count,
  position,
  onStep,
  onClose,
}: {
  q: string;
  results: SearchScreenSearch;
  count: number;
  position: number;
  onStep: (direction: -1 | 1) => void;
  onClose: () => void;
}) {
  const label = count === 0 ? m.episode_no_match({ q }) : m.episode_matches({ count, q });
  return (
    // Top right, as every app's find bar (Téo, 2026-12-02): floating over the
    // transcript's empty right side, held there while it scrolls; it takes no room.
    <div className="pointer-events-none sticky top-xs z-10 flex h-zero items-start justify-end">
      <div className="pointer-events-auto flex items-center gap-xxs corner-s bg-cte-canvas p-xxs shadow-m ring-[1px] ring-neutral-4">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-s"
                aria-label={m.episode_back_to_results()}
                className="p-xs text-cte-text-muted"
                nativeButton={false}
                render={<Link to="/search" search={results} />}
              />
            }
          >
            <ChevronLeftIcon />
          </TooltipTrigger>
          <TooltipPopup>{m.episode_back_to_results()}</TooltipPopup>
        </Tooltip>
        <p role="status" aria-label={label} className="max-w-[12rem] truncate px-xxs text-body-s">
          <span className="marker">{q}</span>
        </p>
        <span className="shrink-0 px-xxs text-body-xs tabular-nums text-cte-text-muted">
          {count === 0
            ? "0"
            : position < 0
              ? String(count)
              : m.episode_match_position({
                  position: String(position + 1),
                  count: String(count),
                })}
        </span>
        {count === 0 ? null : (
          <>
            <Button
              variant="ghost"
              size="icon-s"
              className="p-xs"
              aria-label={m.episode_match_previous()}
              onClick={() => onStep(-1)}
            >
              <ChevronUpIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon-s"
              className="p-xs"
              aria-label={m.episode_match_next()}
              onClick={() => onStep(1)}
            >
              <ChevronDownIcon />
            </Button>
          </>
        )}
        <Button
          variant="ghost"
          size="icon-s"
          className="p-xs"
          aria-label={m.episode_match_close()}
          onClick={onClose}
        >
          <XIcon />
        </Button>
      </div>
    </div>
  );
}

/** The app in front on the Mac when a turn was said, where it changes: its icon, named on hover. */
function SaidIn({ app }: { app: EpisodeApp }) {
  const label = m.episode_said_in({ app: app.name });
  return (
    <span title={label} className="mt-xxs inline-flex">
      <AppIcon app={{ bundleId: app.bundleId }} name={app.name} />
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** What every row of the transcript calls back, through one object that never changes. */
interface RowActions {
  play(index: number, event: MouseEvent<HTMLElement>): void;
  key(event: KeyboardEvent<HTMLElement>, index: number): void;
  register(index: number, button: HTMLElement | null): void;
  edit(index: number): void;
  /** A double-click on a sentence: corrected in place, the word chosen. */
  quickEdit(index: number, event: MouseEvent<HTMLElement>): void;
  endEdit(index: number, end: EditEnd): void;
  playFrom(index: number): void;
  split(atMs: number): void;
  openPage(segmentId: number): void;
  /** « Supprimer » from a sentence's menu; ⇧ extends the passage. */
  remove(index: number, extend: boolean): void;
  drop(event: DragEvent<HTMLDivElement>, segmentId: number): void;
}

/** Adding context, read only by the paperclips a pointer or the focus reached. */
const AddingContext = createContext<ReturnType<typeof useContextAdd> | null>(null);

const NO_MARKS: readonly ContextItem[] = [];

/** The named voice of a turn: its first sentence's speaker. */
function speakerOf(detail: EpisodeDetail, turn: TranscriptTurn): EpisodeSpeaker | null {
  const label = detail.segments[turn.segments[0] ?? -1]?.speakerLabel ?? null;
  return label === null ? null : (detail.speakers.find((s) => s.label === label) ?? null);
}

/**
 * One speaker turn. Its menus, paperclips and voice popover mount once the
 * pointer or the focus reaches it (« armed »): a two-hour call has thousands
 * of sentences, and each closed menu still costs its components. Until then
 * the same buttons stand in, looking the same; the focus that arrived on one
 * moves to the real control in its place.
 */
const TurnRow = memo(function TurnRow({
  turn,
  segments,
  speaker,
  runId,
  episodeId,
  episodeStart,
  playing,
  currentMatch,
  span,
  editing,
  editTarget,
  pinned,
  deletable,
  splittable,
  splitPendingAt,
  actions,
  source,
}: {
  turn: TranscriptTurn;
  segments: readonly TranscriptSegment[];
  speaker: EpisodeSpeaker | null;
  /** The transcript whose voices may be named here; null where they are not. */
  runId: number | null;
  episodeId: number;
  episodeStart: number;
  /** The sentence playing, by index, when it is in this turn; -1 otherwise. */
  playing: number;
  currentMatch: number;
  /** The passage chosen for deletion, when it reaches this turn. */
  span: { readonly startMs: number; readonly endMs: number } | null;
  /** The sentence open for correction, when it is in this turn. */
  editing: Editing | null;
  editTarget: { readonly episodeId: number; readonly runId: number } | null;
  pinned: ReadonlyMap<number, readonly ContextItem[]>;
  deletable: boolean;
  splittable: boolean;
  splitPendingAt: number | null;
  actions: RowActions;
  /** A video's or a dictation's mark in place of a face: its voices are never named (ADR 012). */
  source: ReactNode;
}) {
  const [armed, setArmed] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  /** Which of the row's buttons had the focus when it armed, to give it back. */
  const refocus = useRef(-1);
  useLayoutEffect(() => {
    if (!armed || refocus.current < 0) return;
    row.current?.querySelectorAll("button").item(refocus.current)?.focus({ preventScroll: true });
    refocus.current = -1;
  }, [armed]);
  const holdsPlaying = playing >= 0;
  return (
    <li
      ref={row}
      className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-s"
      onPointerEnter={armed ? undefined : () => setArmed(true)}
      onFocusCapture={
        armed
          ? undefined
          : (event) => {
              const focused: EventTarget = event.target;
              const buttons = [...(row.current?.querySelectorAll("button") ?? [])];
              refocus.current =
                focused instanceof HTMLButtonElement ? buttons.indexOf(focused) : -1;
              setArmed(true);
            }
      }
    >
      {/*
       * A chat's look (Téo, 2026-12-02): the voice's face centred on its name
       * and time, its words under them. Face and name answer the pointer
       * together: a line draws itself under the name, and a click on either
       * asks who it is.
       */}
      <div data-who className="contents">
        {source === null ? (
          <button
            type="button"
            tabIndex={-1}
            aria-hidden
            className="col-start-1 row-start-1 self-center corner-full"
            onClick={(event) =>
              event.currentTarget
                .closest("li")
                ?.querySelector<HTMLButtonElement>("[data-who-name]")
                ?.click()
            }
          >
            <VoiceAvatar
              name={
                turn.voice.kind === "self" || turn.voice.kind === "person"
                  ? voiceName(turn.voice)
                  : (speaker?.person?.name ?? null)
              }
              voice={turn.voice}
            />
          </button>
        ) : (
          <span aria-hidden className="col-start-1 row-start-1 flex size-[1.75rem] self-center">
            {source}
          </span>
        )}
        <div className="col-start-2 row-start-1 flex min-h-[1.75rem] flex-wrap items-center gap-x-xs">
          <TurnVoice
            voice={turn.voice}
            speaker={speaker}
            runId={runId}
            episodeId={episodeId}
            armed={armed}
          />
          {/* Into the recording here; the clock time (as search shows it) on hover. */}
          <span
            title={clock(turn.startMs)}
            className={cn(
              "font-data text-body-xs tabular-nums",
              holdsPlaying ? "font-medium text-cte-text" : "text-cte-text-muted",
            )}
          >
            {formatOffset(turn.startMs - episodeStart)}
          </span>
          {turn.app === null ? null : <SaidIn app={turn.app} />}
        </div>
      </div>
      <div className="col-start-2 row-start-2 flex min-w-0 flex-col">
        {turn.segments.map((index) => {
          const segment = segments[index];
          if (segment === undefined) return null;
          return (
            <SegmentRow
              key={segment.id}
              segment={segment}
              index={index}
              episodeId={episodeId}
              offset={formatOffset(segment.startMs - episodeStart)}
              playing={index === playing}
              currentMatch={index === currentMatch}
              chosen={span !== null && inSpan(segment, span)}
              marks={pinned.get(segment.id) ?? NO_MARKS}
              editTarget={editTarget}
              editing={editing?.index === index ? editing : null}
              splittable={splittable && segment.startMs > episodeStart}
              deletable={deletable}
              splitting={splitPendingAt === segment.startMs}
              armed={armed}
              actions={actions}
            />
          );
        })}
      </div>
    </li>
  );
});

const SegmentRow = memo(function SegmentRow({
  segment,
  index,
  episodeId,
  offset,
  playing,
  currentMatch,
  chosen,
  marks,
  editTarget,
  editing,
  splittable,
  deletable,
  splitting,
  armed,
  actions,
}: {
  segment: TranscriptSegment;
  index: number;
  episodeId: number;
  offset: string;
  playing: boolean;
  currentMatch: boolean;
  chosen: boolean;
  /** The context pinned to the sentence. */
  marks: readonly ContextItem[];
  /** The transcript a correction goes to; null where sentences cannot be corrected. */
  editTarget: { readonly episodeId: number; readonly runId: number } | null;
  /** Open for correction: the field takes the sentence's place, as wide, its buttons kept. */
  editing: Editing | null;
  splittable: boolean;
  deletable: boolean;
  /** « Séparer ici » is under way at this sentence. */
  splitting: boolean;
  armed: boolean;
  actions: RowActions;
}) {
  return (
    <div
      className={cn(
        "group/segment -mx-xs flex items-start gap-xxs corner-s",
        "transition-[background-color] duration-motion ease-motion motion-reduce:transition-none",
        // Lighter than the buttons' own fill, so a button under the pointer still shows it.
        "hover:bg-neutral-2",
        playing && "bg-neutral-3",
      )}
      onDragOver={(event) => {
        if (!carriesContext(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(event) => {
        // Dropped on a sentence: pinned there, not to the whole conversation.
        event.preventDefault();
        event.stopPropagation();
        actions.drop(event, segment.id);
      }}
    >
      {editing !== null && editTarget !== null ? (
        <SegmentEditor
          target={editTarget}
          segment={segment}
          selection={editing.selection}
          onDone={(end) => actions.endEdit(index, end)}
        />
      ) : (
        <SegmentButton
          segment={segment}
          playing={playing}
          currentMatch={currentMatch}
          offset={offset}
          register={(button) => actions.register(index, button)}
          chosen={chosen}
          onPlay={(event) => actions.play(index, event)}
          onDoubleClick={(event) => actions.quickEdit(index, event)}
          onKeyDown={(event) => actions.key(event, index)}
        />
      )}
      {marks.length === 0 ? null : (
        <Button
          variant="ghost"
          size="icon-s"
          aria-label={m.context_marker()}
          title={marks.map(contextName).join(", ")}
          className="shrink-0 p-xs text-cte-text-muted control-hover:bg-neutral-4"
          onClick={() => showContextItem(marks[0]?.id)}
        >
          <PinIcon />
        </Button>
      )}
      {armed ? (
        <SegmentAdd episodeId={episodeId} segmentId={segment.id} />
      ) : (
        <StandIn label={m.context_add_here()}>
          <FilePlusIcon />
        </StandIn>
      )}
      {armed ? (
        /* The sentence's own actions in one « ⋯ » (ADR 037). */
        <Menu>
          <MenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-s"
                aria-label={m.episode_segment_more()}
                className={segmentAction}
                isPending={splitting}
              />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem icon={<PlayIcon />} onClick={() => actions.playFrom(index)}>
              {m.episode_segment_play()}
            </MenuItem>
            {/* Where the page's video was then (YouTube, ADR 023): open it there. */}
            {segment.mediaMs === null ? null : (
              <MenuItem icon={<ExternalLinkIcon />} onClick={() => actions.openPage(segment.id)}>
                {m.episode_segment_open_at({ time: formatOffset(segment.mediaMs) })}
              </MenuItem>
            )}
            {editTarget !== null ? (
              <MenuItem icon={<PenIcon />} onClick={() => actions.edit(index)}>
                {m.episode_segment_edit()}
              </MenuItem>
            ) : null}
            {splittable ? (
              <MenuItem icon={<ScissorsIcon />} onClick={() => actions.split(segment.startMs)}>
                {m.episode_segment_split()}
              </MenuItem>
            ) : null}
            {deletable ? (
              <>
                <MenuSeparator />
                <MenuItem
                  variant="danger"
                  icon={<TrashIcon />}
                  onClick={(event) => actions.remove(index, event.shiftKey)}
                >
                  {m.episode_segment_delete()}
                </MenuItem>
              </>
            ) : null}
          </MenuPopup>
        </Menu>
      ) : (
        <StandIn label={m.episode_segment_more()} menu>
          <EllipsisIcon />
        </StandIn>
      )}
    </div>
  );
});

/** « Ajouter du contexte ici », on a sentence. */
function SegmentAdd({ episodeId, segmentId }: { episodeId: number; segmentId: number }) {
  const adding = use(AddingContext);
  if (adding === null) return null;
  return (
    <ContextAddPopover
      episodeId={episodeId}
      segmentId={segmentId}
      adding={adding}
      trigger={<FilePlusIcon />}
      size="icon-s"
      className={segmentAction}
    />
  );
}

/** A sentence's action as it looks before its row is armed: the same small ghost button. */
function StandIn({
  label,
  menu = false,
  children,
}: {
  label: string;
  menu?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-slot="button"
      aria-label={label}
      aria-haspopup={menu ? "menu" : "dialog"}
      className={cn(buttonVariants({ variant: "ghost", size: "icon-s" }), segmentAction)}
    >
      <span data-slot="button-label" className="inline-flex items-center gap-xs">
        {children}
      </span>
    </button>
  );
}

/**
 * The voice of a turn, named on click where voices may be recognised; Sondine's
 * guess reads « Marie ? » and is answered from it. Before its row is armed,
 * the same name stands in.
 */
function TurnVoice({
  voice,
  speaker,
  runId,
  episodeId,
  armed,
}: {
  voice: Voice;
  speaker: EpisodeSpeaker | null;
  runId: number | null;
  episodeId: number;
  armed: boolean;
}) {
  if (speaker === null || runId === null) {
    return <span className="font-body font-medium text-body-s">{voiceName(voice)}</span>;
  }
  const entry = { label: speaker.label, voice, voicedMs: speaker.voicedMs };
  if (!armed) {
    return (
      <VoiceNameStandIn
        entry={entry}
        person={speaker.person}
        recognized={speaker.recognized}
        suggestion={speaker.suggestion}
        compact
      />
    );
  }
  return (
    <VoiceName
      // A new transcript is a new voice, even under the same label.
      key={`${runId}:${speaker.label}`}
      entry={entry}
      episodeId={episodeId}
      runId={runId}
      person={speaker.person}
      recognized={speaker.recognized}
      suggestion={speaker.suggestion}
      compact
    />
  );
}
