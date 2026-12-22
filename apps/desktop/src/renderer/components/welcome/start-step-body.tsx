import type { AnalysisAutomaticStart } from "@sondine/api";
import { ClockIcon, MicrophoneIcon, PauseIcon, type IconProps } from "@sondine/ui/icon";
import type { ComponentType } from "react";
import { m } from "../../paraglide/messages.js";
import type { StartNotes } from "./welcome-steps";

// The first run's last step, before « Commencer l'écoute » (Téo,
// 2026-11-28: fewer words, more to see): one line, three short ones beside
// their icons, as the Cloud's terms, then only what is missing. When it
// transcribes follows the engine (ADR 067).

const POINTS: readonly {
  readonly Icon: ComponentType<IconProps>;
  readonly text: (start: AnalysisAutomaticStart) => string;
}[] = [
  { Icon: MicrophoneIcon, text: () => m.welcome_start_point_sources() },
  { Icon: PauseIcon, text: () => m.welcome_start_point_pause() },
  {
    Icon: ClockIcon,
    text: (start) =>
      start === "in-use"
        ? m.welcome_start_point_transcribe_in_use()
        : m.welcome_start_point_transcribe(),
  },
];

export function StartBody({
  lead,
  notes,
  automaticStart,
}: {
  /** The one line: what listening does, or where it stands. */
  readonly lead: string;
  readonly notes: StartNotes;
  readonly automaticStart: AnalysisAutomaticStart;
}) {
  const missing = [
    notes.noModel ? m.welcome_no_model_note() : null,
    notes.missing.includes("microphone") ? m.welcome_no_microphone_note() : null,
    notes.missing.includes("systemAudio") ? m.welcome_no_system_audio_note() : null,
  ].filter((line) => line !== null);
  return (
    <>
      <p className="text-body-m">{lead}</p>
      <ul className="flex flex-col gap-m text-body-s">
        {POINTS.map(({ Icon, text }) => (
          <li key={text(automaticStart)} className="flex items-center gap-s">
            <span
              aria-hidden
              className="flex size-[2.25rem] shrink-0 items-center justify-center corner-full bg-neutral-3 text-body-l text-cte-text-muted"
            >
              <Icon />
            </span>
            {text(automaticStart)}
          </li>
        ))}
      </ul>
      {missing.length === 0 ? null : (
        <ul className="flex flex-col gap-xxs text-body-s text-cte-text-muted">
          {missing.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </>
  );
}
