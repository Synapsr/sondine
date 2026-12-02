import { Button } from "@sondine/ui/components/button";
import { Kbd, KbdGroup } from "@sondine/ui/components/kbd";
import { useHotkeyRecorder } from "@tanstack/react-hotkeys";
import { useState } from "react";
import { m } from "../../paraglide/messages.js";
import {
  displayBinding,
  SHORTCUT_ACTIONS,
  SHORTCUT_GROUP_LABELS,
  SHORTCUT_GROUPS,
  SHORTCUT_IDS,
  type ShortcutGroup,
  type ShortcutId,
} from "../../shortcuts/registry";
import { useShortcuts } from "../../shortcuts/shortcuts-provider";
import { shortcutAnchor } from "./settings-index";
import { InfoTip, SettingsGroup, SettingsRow } from "./settings-rows";

// Settings ▸ Raccourcis (Téo, 2026-12-02): every key of the app, in groups,
// as the registry has them (renderer/shortcuts/registry.ts). A click records
// a new key (⎋ cancels, ⌫ unbinds); a key another action has is refused, in
// one line under the row; « Rétablir » puts the default back, one or all.
// The keys a field or a list uses for itself stay theirs and are not here.

const idsOf = (group: ShortcutGroup) =>
  SHORTCUT_IDS.filter((id) => SHORTCUT_ACTIONS[id].group === group);

export function ShortcutsSection() {
  const { overrides, resetAll } = useShortcuts();
  const changed = Object.keys(overrides).length > 0;
  return (
    <div className="flex max-w-[40rem] flex-col gap-xl">
      {SHORTCUT_GROUPS.map((group) => (
        <SettingsGroup
          key={group}
          title={SHORTCUT_GROUP_LABELS[group]()}
          hint={group === "system" ? <InfoTip info={m.shortcuts_system_info()} /> : undefined}
        >
          {idsOf(group).map((id) => (
            <ShortcutRow key={id} id={id} />
          ))}
        </SettingsGroup>
      ))}
      {changed ? (
        <Button variant="secondary" className="self-start" onClick={resetAll}>
          {m.shortcuts_reset_all()}
        </Button>
      ) : null}
    </div>
  );
}

function ShortcutRow({ id }: { id: ShortcutId }) {
  const { bindings, overrides, platform, rebind, reset } = useShortcuts();
  const [problem, setProblem] = useState<string | null>(null);
  const label = SHORTCUT_ACTIONS[id].label();
  const apply = (binding: string | null) => {
    const result = rebind(id, binding);
    if (result.ok) setProblem(null);
    else if (result.reason === "conflict")
      setProblem(m.shortcuts_conflict({ action: SHORTCUT_ACTIONS[result.conflictsWith].label() }));
    else setProblem(m.shortcuts_invalid());
  };
  const recorder = useHotkeyRecorder({
    onRecord: (hotkey) => {
      if (typeof hotkey === "string") apply(hotkey);
    },
    onClear: () => apply(null),
  });
  const binding = bindings[id];
  const keys = binding === null ? null : displayBinding(binding, platform).split(" ");
  return (
    <SettingsRow
      anchor={shortcutAnchor(id)}
      label={label}
      description={
        problem === null ? undefined : (
          <span role="alert" className="text-error">
            {problem}
          </span>
        )
      }
      control={
        <span className="flex items-center gap-xs">
          {overrides[id] === undefined || recorder.isRecording ? null : (
            <Button
              variant="ghost"
              onClick={() => {
                reset(id);
                setProblem(null);
              }}
            >
              {m.shortcuts_reset()}
            </Button>
          )}
          <Button
            variant="secondary"
            aria-label={m.shortcuts_change({ action: label })}
            aria-pressed={recorder.isRecording}
            onClick={() =>
              recorder.isRecording ? recorder.cancelRecording() : recorder.startRecording()
            }
            className="min-w-[7rem] justify-center"
          >
            {recorder.isRecording ? (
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
