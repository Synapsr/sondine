import { m } from "../../paraglide/messages.js";
import { useDisplaySettings } from "../today/display-settings";
import { SettingsSwitchRow } from "./settings-rows";

/**
 * « Afficher les traces » (Téo, 2026-12-03): off by default, the day shows no
 * trace; on, they close it in a quiet part of their own.
 */
export function TracesSwitch() {
  const display = useDisplaySettings();
  return (
    <SettingsSwitchRow
      anchor="traces"
      label={m.settings_show_traces()}
      info={m.settings_show_traces_hint()}
      checked={display.settings?.traces}
      onCheckedChange={(checked) => display.update({ traces: checked })}
    />
  );
}
