import type { DictationSettings } from "@sondine/api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { errorMessage, orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { ShortcutRecorder, shortcutLabel } from "./dictate-recorder";
import { withShortcut } from "./dictate-shortcut";
import { SettingsRow } from "./settings-rows";

// The dictation's keys in Settings ▸ Raccourcis (ADR 056, ADR 060), with the
// app's keys from any app: changed here as on the Dictée page, one key alone
// (Fn) included. They stay the dictation's settings, kept once: Carbon takes
// a key's place, the registry a key as it reads. Core refuses a key the app's
// registry holds, and the registry one of these.

export function DictateShortcutRows() {
  const queryClient = useQueryClient();
  const status = useQuery(orpc.dictation.status.queryOptions());
  const set = useMutation(
    orpc.dictation.setSettings.mutationOptions({
      onSuccess: (data) => queryClient.setQueryData(orpc.dictation.status.queryKey(), data),
    }),
  );
  const settings = status.data?.settings;
  if (settings === undefined || !settings.enabled) return null;
  const save = (patch: Partial<DictationSettings>) => set.mutate({ ...settings, ...patch });
  const refused =
    set.error === null ? undefined : (
      <span role="alert" className="text-error">
        {errorMessage(set.error)}
      </span>
    );
  return (
    <>
      <SettingsRow
        label={m.settings_dictate_switch()}
        description={refused}
        control={
          <span className="flex flex-col items-end gap-xs">
            {settings.shortcuts.map((shortcut, index) => (
              <ShortcutRecorder
                key={shortcutLabel(shortcut)}
                kind="dictation"
                label={m.settings_dictate_switch()}
                value={shortcut}
                onChange={(next) => {
                  const shortcuts = withShortcut(settings.shortcuts, next, index);
                  if (shortcuts !== null) save({ shortcuts });
                }}
              />
            ))}
          </span>
        }
      />
      <SettingsRow
        label={m.tray_dictate_paste_last()}
        control={
          <ShortcutRecorder
            kind="chord"
            label={m.tray_dictate_paste_last()}
            value={settings.pasteLast}
            onChange={(pasteLast) => save({ pasteLast })}
          />
        }
      />
    </>
  );
}
