import type { EpisodeDetail, EpisodeSpeaker, VoiceMatch } from "@sondine/api";
import {
  Popover,
  PopoverDescription,
  PopoverPopup,
  PopoverTrigger,
} from "@sondine/ui/components/popover";
import { Separator } from "@sondine/ui/components/separator";
import { ChevronRightIcon, MergeIcon, PenIcon, PlayIcon } from "@sondine/ui/icon";
import { useMemo, useState } from "react";
import { cn } from "@sondine/ui";
import { formatDuration, voiceName } from "../../lib/labels";
import {
  episodeVoices,
  voiceGroups,
  voiceTint,
  type EpisodeVoice,
  type Voice,
  type VoiceGroup,
} from "../../lib/voices";
import { m } from "../../paraglide/messages.js";
import { usePlayer } from "../player/player-provider";
import { passagesOf } from "./voice-changes";
import {
  ConfirmButton,
  GuessQuestion,
  guessOf,
  useVoiceActions,
  VoiceEditor,
  VoiceHeading,
  VoiceLabel,
  voicePopupClassName,
  type VoiceActions,
  type VoiceTarget,
} from "./voice-name";
import { popoverRowClassName } from "../shell/popover-parts";

// The episode's voices in its header, grouped (Téo, 2026-11-29): one avatar
// per person, four at most, then « +2 ». Hovering or clicking them lists each
// person with their speaking time; two voices diarization numbered apart for
// « Marie » are one person with their time added (ADR 038), and they stay
// visible in her view. A person's view: « Écouter » plays their first
// passage, and that is where they are named, their guess answered, or (an
// unnamed voice) merged with another the user hears is the same person. A
// guess keeps its ✓ beside its row, one click (ADR 037).

/** What a person's view shows: the person, one of their voices, naming one, or merging one. */
type View =
  | { readonly kind: "main" }
  | { readonly kind: "voice"; readonly label: string }
  | { readonly kind: "edit"; readonly label: string; readonly back: View }
  | { readonly kind: "merge"; readonly label: string; readonly back: View };

const MAIN: View = { kind: "main" };

/** Avatars side by side before « +N ». */
const STACK = 4;

export function VoiceBadges({ detail }: { detail: EpisodeDetail }) {
  const groups = useMemo(() => voiceGroups(episodeVoices(detail.speakers)), [detail.speakers]);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  if (groups.length === 0) return null;
  const group = picked === null ? undefined : groups.find((each) => each.key === picked);
  const close = () => {
    setOpen(false);
    setPicked(null);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        // Hovering opened the list; once in a person's view, only a click or Escape closes.
        if (!next && picked !== null && details.reason === "trigger-hover") return;
        setOpen(next);
        if (!next) setPicked(null);
      }}
    >
      <PopoverTrigger
        openOnHover
        closeDelay={150}
        aria-label={m.episode_voices()}
        render={
          <button type="button" className="flex items-center self-start corner-full focus-ring" />
        }
      >
        {groups.slice(0, STACK).map((each) => (
          <VoiceAvatar
            key={each.key}
            name={groupName(each, detail)}
            voice={each.voice}
            className="-ms-xxs ring-[2px] ring-cte-canvas first:ms-zero"
          />
        ))}
        {groups.length > STACK ? (
          <span className="ms-xs text-body-xs tabular-nums text-cte-text-muted">
            +{groups.length - STACK}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup align="start" className={voicePopupClassName}>
        {group === undefined ? (
          <ul aria-label={m.episode_voices()} className="flex flex-col gap-xxs">
            {groups.map((each) => (
              <VoiceRow
                // A new transcript is a new voice, even under the same label.
                key={`${detail.analysis?.runId ?? 0}:${each.key}`}
                group={each}
                detail={detail}
                onPick={() => setPicked(each.key)}
              />
            ))}
          </ul>
        ) : (
          <PersonView
            key={`${detail.analysis?.runId ?? 0}:${group.key}`}
            group={group}
            detail={detail}
            onList={() => setPicked(null)}
            onLeave={close}
          />
        )}
      </PopoverPopup>
    </Popover>
  );
}

/** A person's initial in a circle, in their highlighter; « ? » for a voice nobody is known as. */
function VoiceAvatar({
  name,
  voice,
  className,
}: {
  name: string | null;
  voice: Voice;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-[1.75rem] shrink-0 items-center justify-center corner-full",
        voiceTint(voice)?.fill ?? "bg-neutral-3",
        "font-body font-medium text-body-xs text-cte-text",
        className,
      )}
    >
      {name === null ? "?" : name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

/** The name an avatar shows: the person's, or the guess's; null for an unknown voice. */
function groupName(group: VoiceGroup, detail: EpisodeDetail): string | null {
  const { voice } = group;
  if (voice.kind === "self" || voice.kind === "person") return voiceName(voice);
  const speaker = detail.speakers.find((each) => each.label === group.entries[0]?.label);
  const guess =
    speaker === undefined ? null : guessOf(speaker.person, speaker.recognized, speaker.suggestion);
  return guess?.person.name ?? null;
}

/** What a person's row and view read of their voices, and how to name them. */
function usePersonVoices(group: VoiceGroup, detail: EpisodeDetail, onDone: () => void) {
  const actions = useVoiceActions(onDone);
  const runId = detail.analysis?.runId ?? null;
  const naming = runId !== null && detail.recognized;
  const speakerOf = (label: string) => detail.speakers.find((speaker) => speaker.label === label);
  const guessFor = (label: string) => {
    const speaker = speakerOf(label);
    return !naming || speaker === undefined
      ? null
      : guessOf(speaker.person, speaker.recognized, speaker.suggestion);
  };
  const isRecognition = (label: string) => {
    const guess = guessFor(label);
    return guess !== null && guess === speakerOf(label)?.recognized;
  };
  const shown = group.entries.find((entry) => entry.voice === group.voice) ?? group.entries[0];
  const guesses = group.entries.flatMap((entry) => {
    const guess = guessFor(entry.label);
    return guess === null ? [] : [{ entry, guess }];
  });
  const target = (label: string): VoiceTarget | null =>
    runId === null ? null : { episodeId: detail.episode.id, runId, label };
  const confirmAll = () => {
    for (const { entry, guess } of guesses) {
      const at = target(entry.label);
      if (at !== null) void actions.name(at, { kind: "existing", person: guess.person });
    }
  };
  return {
    actions,
    naming,
    speakerOf,
    guessFor,
    isRecognition,
    shown,
    guesses,
    target,
    confirmAll,
  };
}

/** One person in the list: their name and time, their guess's ✓; a click opens their view. */
function VoiceRow({
  group,
  detail,
  onPick,
}: {
  group: VoiceGroup;
  detail: EpisodeDetail;
  onPick: () => void;
}) {
  const voices = usePersonVoices(group, detail, () => {});
  const { shown, guesses } = voices;
  if (shown === undefined) return null;
  return (
    <li className="flex items-center gap-xxs">
      <button type="button" className={cn(popoverRowClassName, "min-w-0 flex-1")} onClick={onPick}>
        <VoiceAvatar name={groupName(group, detail)} voice={group.voice} />
        <span className="min-w-0 flex-1 truncate font-medium">
          <VoiceLabel
            voice={shown}
            guess={voices.guessFor(shown.label)}
            recognized={voices.isRecognition(shown.label)}
          />
        </span>
        <span className="text-body-xs tabular-nums text-cte-text-muted">
          {formatDuration(group.voicedMs)}
        </span>
        <ChevronRightIcon />
      </button>
      {guesses[0] === undefined ? null : (
        <ConfirmButton name={guesses[0].guess.person.name} onConfirm={voices.confirmAll} />
      )}
    </li>
  );
}

/** One person's view in the popover, back to the list in one click. */
function PersonView({
  group,
  detail,
  onList,
  onLeave,
}: {
  group: VoiceGroup;
  detail: EpisodeDetail;
  onList: () => void;
  onLeave: () => void;
}) {
  const [view, setView] = useState<View>(MAIN);
  const voices = usePersonVoices(group, detail, onLeave);
  if (voices.shown === undefined) return null;
  return (
    <BadgeView
      view={view}
      group={group}
      shown={voices.shown}
      detail={detail}
      naming={voices.naming}
      guessFor={voices.guessFor}
      isRecognition={voices.isRecognition}
      speakerOf={voices.speakerOf}
      target={voices.target}
      actions={voices.actions}
      onView={setView}
      onList={onList}
      onLeave={onLeave}
    />
  );
}

function BadgeView({
  view,
  group,
  shown,
  detail,
  naming,
  guessFor,
  isRecognition,
  speakerOf,
  target,
  actions,
  onView,
  onList,
  onLeave,
}: {
  view: View;
  group: VoiceGroup;
  shown: EpisodeVoice;
  detail: EpisodeDetail;
  naming: boolean;
  guessFor: (label: string) => VoiceMatch | null;
  isRecognition: (label: string) => boolean;
  speakerOf: (label: string) => EpisodeSpeaker | undefined;
  target: (label: string) => VoiceTarget | null;
  actions: VoiceActions;
  onView: (view: View) => void;
  /** Back to the list of people. */
  onList: () => void;
  onLeave: () => void;
}) {
  const entryOf = (label: string) => group.entries.find((entry) => entry.label === label);
  if (view.kind === "edit" || view.kind === "merge") {
    const entry = entryOf(view.label);
    const at = target(view.label);
    if (entry === undefined || at === null) return null;
    return (
      <>
        {view.kind === "edit" ? (
          <VoiceEditor
            entry={entry}
            target={at}
            person={speakerOf(view.label)?.person ?? null}
            recognized={speakerOf(view.label)?.recognized != null}
            actions={actions}
            onLeave={onLeave}
            onBack={() => onView(view.back)}
          />
        ) : (
          <MergeList
            entry={entry}
            candidates={mergeCandidates(detail, view.label)}
            guessFor={guessFor}
            isRecognition={isRecognition}
            onMerge={(other) => void actions.merge(at, other)}
            onBack={() => onView(view.back)}
          />
        )}
      </>
    );
  }
  const single =
    view.kind === "voice" ? entryOf(view.label) : group.entries.length === 1 ? shown : null;
  if (single === null || single === undefined) {
    // A person with several voices: each listed, opened in a second step.
    return (
      <>
        <BadgeTitle
          voice={shown}
          guess={guessFor(shown.label)}
          recognized={isRecognition(shown.label)}
          voicedMs={group.voicedMs}
          onBack={onList}
        />
        <Listen
          episodeId={detail.episode.id}
          segments={detail.segments}
          labels={group.entries.map((entry) => entry.label)}
        />
        <Separator decorative />
        <ul aria-label={m.voice_group_voices()} className="flex flex-col gap-xxs">
          {group.entries.map((entry) => (
            <li key={entry.label} className="flex flex-col">
              <button
                type="button"
                className={popoverRowClassName}
                onClick={() => onView({ kind: "voice", label: entry.label })}
              >
                <span className="min-w-0 flex-1 truncate text-start">
                  {voiceNumberOf(entry)}
                  {guessFor(entry.label) === null ? null : (
                    <span className="text-cte-text-muted">
                      {" · "}
                      <VoiceLabel
                        voice={entry}
                        guess={guessFor(entry.label)}
                        recognized={isRecognition(entry.label)}
                      />
                    </span>
                  )}
                </span>
                <span className="text-body-xs tabular-nums text-cte-text-muted">
                  {formatDuration(entry.voicedMs)}
                </span>
                <ChevronRightIcon />
              </button>
            </li>
          ))}
        </ul>
      </>
    );
  }
  const speaker = speakerOf(single.label);
  const guess = guessFor(single.label);
  const at = target(single.label);
  const person = speaker?.person ?? null;
  const candidates = naming && person === null ? mergeCandidates(detail, single.label) : [];
  const here: View = view.kind === "voice" ? view : MAIN;
  return (
    <>
      <BadgeTitle
        onBack={view.kind === "voice" ? () => onView(MAIN) : onList}
        voice={single}
        guess={guess}
        recognized={isRecognition(single.label)}
        voicedMs={view.kind === "voice" ? single.voicedMs : group.voicedMs}
        number={view.kind === "voice" ? voiceNumberOf(single) : null}
      />
      {guess !== null && at !== null ? (
        <GuessQuestion
          guess={guess}
          recognized={isRecognition(single.label)}
          onYes={() => void actions.name(at, { kind: "existing", person: guess.person })}
          onNo={() => void actions.refuse(at, guess.person.id)}
          onEdit={() => onView({ kind: "edit", label: single.label, back: here })}
        />
      ) : null}
      {!naming && single.voice.kind === "self" ? (
        <PopoverDescription className="px-xs">{m.voice_self_hint()}</PopoverDescription>
      ) : null}
      {naming && at !== null && guess === null && person === null ? (
        // An unknown voice: hear it, then say who it is, here.
        <>
          <Listen
            episodeId={detail.episode.id}
            segments={detail.segments}
            labels={[single.label]}
          />
          <VoiceEditor
            entry={single}
            target={at}
            person={null}
            recognized={false}
            actions={actions}
            onLeave={onLeave}
            titled={false}
          />
        </>
      ) : (
        <div className="flex flex-col gap-xxs">
          <Listen
            episodeId={detail.episode.id}
            segments={detail.segments}
            labels={[single.label]}
          />
          {naming && person !== null ? (
            <button
              type="button"
              className={popoverRowClassName}
              onClick={() => onView({ kind: "edit", label: single.label, back: here })}
            >
              <PenIcon />
              {m.voice_rename()}
            </button>
          ) : null}
          {candidates.length > 0 ? (
            <button
              type="button"
              className={popoverRowClassName}
              onClick={() => onView({ kind: "merge", label: single.label, back: here })}
            >
              <MergeIcon />
              {m.voice_merge()}
            </button>
          ) : null}
        </div>
      )}
    </>
  );
}

/** « Voix 2 »: a voice by its number, where a person has several. */
function voiceNumberOf(entry: EpisodeVoice): string {
  return entry.voice.kind === "person" || entry.voice.kind === "other"
    ? m.voice_number({ number: String(entry.voice.number) })
    : voiceName(entry.voice);
}

function BadgeTitle({
  voice,
  guess,
  recognized,
  voicedMs,
  number = null,
  onBack,
}: {
  voice: EpisodeVoice;
  guess: VoiceMatch | null;
  recognized: boolean;
  voicedMs: number;
  /** « Voix 2 », when the badge holds several voices. */
  number?: string | null;
  onBack: () => void;
}) {
  return (
    <VoiceHeading onBack={onBack}>
      <span className="min-w-0 truncate">
        {number ?? <VoiceLabel voice={voice} guess={guess} recognized={recognized} />}
      </span>
      <span className="text-body-xs font-regular text-cte-text-muted">
        {formatDuration(voicedMs)}
      </span>
    </VoiceHeading>
  );
}

/** « Écouter »: the voice's first passage plays now; the transcript follows what plays. */
function Listen({
  episodeId,
  segments,
  labels,
}: {
  episodeId: number;
  segments: EpisodeDetail["segments"];
  labels: readonly string[];
}) {
  const player = usePlayer();
  const key = labels.join("\n");
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- the labels by value.
  const passages = useMemo(() => passagesOf(segments, new Set(labels)), [segments, key]);
  const first = passages[0];
  if (first === undefined) return null;
  return (
    <button
      type="button"
      className={popoverRowClassName}
      onClick={() => void player.play(episodeId, first.startMs)}
    >
      <PlayIcon />
      {m.voice_listen()}
    </button>
  );
}

/** The other unnamed voices of the transcript: what « Fusionner avec… » offers. */
function mergeCandidates(detail: EpisodeDetail, label: string): EpisodeVoice[] {
  return episodeVoices(detail.speakers).filter(
    (entry) =>
      entry.label !== label &&
      detail.speakers.find((speaker) => speaker.label === entry.label)?.person === null,
  );
}

/** « Fusionner avec… »: the voice picked is the same person; both become one. */
function MergeList({
  entry,
  candidates,
  guessFor,
  isRecognition,
  onMerge,
  onBack,
}: {
  entry: EpisodeVoice;
  candidates: readonly EpisodeVoice[];
  guessFor: (label: string) => VoiceMatch | null;
  isRecognition: (label: string) => boolean;
  onMerge: (other: string) => void;
  onBack: () => void;
}) {
  return (
    <>
      <VoiceHeading onBack={onBack}>{m.voice_merge()}</VoiceHeading>
      <PopoverDescription className="px-xs">
        {m.voice_merge_hint({ name: voiceName(entry.voice) })}
      </PopoverDescription>
      <ul aria-label={m.voice_merge()} className="flex flex-col gap-xxs">
        {candidates.map((candidate) => (
          <li key={candidate.label} className="flex flex-col">
            <button
              type="button"
              className={popoverRowClassName}
              onClick={() => onMerge(candidate.label)}
            >
              <span className="min-w-0 flex-1 truncate text-start">
                <VoiceLabel
                  voice={candidate}
                  guess={guessFor(candidate.label)}
                  recognized={isRecognition(candidate.label)}
                />
              </span>
              <span className="text-body-xs tabular-nums text-cte-text-muted">
                {formatDuration(candidate.voicedMs)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
