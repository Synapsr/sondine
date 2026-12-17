import { Button } from "@sondine/ui/components/button";
import { Kbd, KbdGroup } from "@sondine/ui/components/kbd";
import { useHotkeyRecorder } from "@tanstack/react-hotkeys";
import { useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useState } from "react";
import { orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { isDictationKey } from "../../../shared/dictation-keys";
import { SHORTCUT_RULES } from "../../../shared/shortcut-rules";
import {
  bindingFromPress,
  displayBinding,
  SHORTCUT_ACTIONS,
  SHORTCUT_GROUP_LABELS,
  SHORTCUT_GROUPS,
  SHORTCUT_IDS,
  type RebindResult,
  type ShortcutGroup,
  type ShortcutId,
} from "../../shortcuts/registry";
import { useShortcuts } from "../../shortcuts/shortcuts-provider";
import { AnnotationDrawKeyRow } from "./annotation-draw-key-row";
import { DictateShortcutRows } from "./dictate-shortcut-row";
import { shortcutAnchor } from "./settings-index";
import { InfoTip, SettingsGroup, SettingsRow } from "./settings-rows";

// Settings ▸ Raccourcis (Téo, 2026-12-02): every key of the app, in groups,
// as the registry has them (renderer/shortcuts/registry.ts). A click records
// a new key (⎋ cancels, ⌫ unbinds); a key another action has, one the Mac
// keeps, or one from any app without ⌘, ⌃ or ⌥ is refused, in one line under
// the row; « Rétablir » puts the default back, unless another action took
// it meanwhile (said on the row), and « Tout rétablir » every one. One row records
// at a time: another click, or the focus leaving, cancels it. A key is kept
// as it reads on the person's keyboard (registry.ts, `bindingFromPress`).
// The keys a field or a list uses for itself stay theirs and are not here.

const idsOf = (group: ShortcutGroup) =>
  SHORTCUT_IDS.filter((id) => SHORTCUT_ACTIONS[id].group === group);

export function ShortcutsSection() {
  const { overrides, resetAll } = useShortcuts();
  const changed = Object.keys(overrides).length > 0;
  // The row recording a key, if any: only one at a time.
  const [recording, setRecording] = useState<ShortcutId | null>(null);
  // What each row last refused, in one line under it.
  const [problems, setProblems] = useState<Partial<Record<ShortcutId, string>>>({});
  return (
    <div className="flex max-w-[40rem] flex-col gap-xl">
      {SHORTCUT_GROUPS.map((group) => (
        <SettingsGroup
          key={group}
          title={SHORTCUT_GROUP_LABELS[group]()}
          hint={group === "system" ? <InfoTip info={m.shortcuts_system_info()} /> : undefined}
        >
          {idsOf(group).map((id) => (
            <Fragment key={id}>
              <ShortcutRow
                id={id}
                recording={recording === id}
                problem={problems[id] ?? null}
                onProblem={(problem) =>
                  setProblems(({ [id]: _old, ...rest }) =>
                    problem === null ? rest : { ...rest, [id]: problem },
                  )
                }
                onRecording={(on) =>
                  setRecording((current) => (on ? id : current === id ? null : current))
                }
              />
              {/* The key held to draw, beside the capture key (ADR 065). */}
              {id === "annotation.start" ? <AnnotationDrawKeyRow /> : null}
            </Fragment>
          ))}
          {group === "system" ? <DictateShortcutRows /> : null}
        </SettingsGroup>
      ))}
      {changed ? (
        <Button
          variant="secondary"
          className="self-start"
          onClick={() => {
            resetAll();
            setProblems({});
          }}
        >
          {m.shortcuts_reset_all()}
        </Button>
      ) : null}
    </div>
  );
}

/** The line a refused key or reset shows under its row; null once it went through. */
function problemOf(result: RebindResult): string | null {
  if (result.ok) return null;
  switch (result.reason) {
    case "conflict":
      return m.shortcuts_conflict({ action: SHORTCUT_ACTIONS[result.conflictsWith].label() });
    case "reserved":
      return m.shortcuts_reserved();
    case "needs-modifier":
      return m.shortcuts_needs_modifier();
    case "needs-character":
      return m.shortcuts_needs_character();
    case "invalid":
      return m.shortcuts_invalid();
  }
}

function ShortcutRow({
  id,
  recording,
  onRecording,
  problem,
  onProblem,
}: {
  id: ShortcutId;
  /** Whether this row is the one recording. */
  recording: boolean;
  onRecording: (on: boolean) => void;
  problem: string | null;
  onProblem: (problem: string | null) => void;
}) {
  const { bindings, overrides, platform, rebind, reset } = useShortcuts();
  const label = SHORTCUT_ACTIONS[id].label();
  const detail = SHORTCUT_ACTIONS[id].detail?.();
  const dictation = useQuery(orpc.dictation.status.queryOptions()).data?.settings;
  // The dictation's keys are the Mac's while it is on (ADR 056).
  const dictationKeys =
    dictation?.enabled === true
      ? [
          ...dictation.shortcuts.filter((shortcut) => shortcut.kind === "chord"),
          ...(dictation.pasteLast === null ? [] : [dictation.pasteLast]),
        ]
      : [];
  const apply = (binding: string | null) => {
    onRecording(false);
    if (binding !== null && isDictationKey(binding, dictationKeys)) {
      onProblem(m.shortcuts_taken_dictation());
      return;
    }
    onProblem(problemOf(rebind(id, binding)));
  };
  // The key as it reads on the person's keyboard, from the press itself.
  const pressed = useRef<string | null>(null);
  const recorder = useHotkeyRecorder({
    platform,
    validate: (_hotkey, { event }) => {
      pressed.current = bindingFromPress(event, platform);
      return pressed.current !== null;
    },
    onRecord: () => {
      if (pressed.current !== null) apply(pressed.current);
    },
    onClear: () => apply(null),
    onCancel: () => onRecording(false),
  });
  const { isRecording, cancelRecording } = recorder;
  // Another row took over: this one stops.
  useEffect(() => {
    if (!recording && isRecording) cancelRecording();
  }, [recording, isRecording, cancelRecording]);
  const binding = bindings[id];
  const keys = binding === null ? null : displayBinding(binding, platform).split(" ");
  return (
    <SettingsRow
      anchor={shortcutAnchor(id)}
      label={label}
      description={
        problem === null ? (
          detail
        ) : (
          <span role="alert" className="text-error">
            {problem}
          </span>
        )
      }
      control={
        <span className="flex items-center gap-xs">
          {overrides[id] === undefined || isRecording ? null : (
            <Button
              variant="ghost"
              onClick={() => {
                // Refused when another action, or the dictation, took the default meanwhile: said on the row.
                const fallback = SHORTCUT_RULES[id].defaultBinding;
                if (fallback !== null && isDictationKey(fallback, dictationKeys)) {
                  onProblem(m.shortcuts_taken_dictation());
                  return;
                }
                onProblem(problemOf(reset(id)));
              }}
            >
              {m.shortcuts_reset()}
            </Button>
          )}
          <Button
            variant="secondary"
            aria-label={m.shortcuts_change({ action: label })}
            aria-pressed={isRecording}
            onClick={() => {
              if (isRecording) {
                cancelRecording();
                onRecording(false);
              } else {
                onRecording(true);
                recorder.startRecording();
              }
            }}
            // The focus leaving (another control, another app) cancels.
            onBlur={() => {
              if (!isRecording) return;
              cancelRecording();
              onRecording(false);
            }}
            className="min-w-[7rem] justify-center"
          >
            {isRecording ? (
              m.shortcuts_record()
            ) : keys === null ? (
              <span className="text-cte-text-muted">{m.shortcuts_none()}</span>
            ) : (
              <KbdGroup>
                {keys.map((key) => (
                  <Kbd key={key}>{key}</Kbd>
                ))}
              </KbdGroup>
            )}
          </Button>
        </span>
      }
    />
  );
}
