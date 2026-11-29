import type { LiveState } from "@sondine/api";
import { useMutation, useQuery } from "@tanstack/react-query";
import { orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { SettingsSwitchRow } from "./settings-rows";
import { ModelPanel } from "../models/model-panel";

// « Texte en direct » (architecture §10): the switch, what it does, why it
// rests now, and its small model, installed like the transcript's.

const restText: Partial<Record<LiveState, () => string>> = {
  "no-model": () => m.settings_live_no_model(),
  blocked: () => m.settings_live_blocked(),
  "on-battery": () => m.settings_live_on_battery(),
  hot: () => m.settings_live_hot(),
  memory: () => m.settings_live_memory(),
};

export function LiveTextSection() {
  const status = useQuery(orpc.status.watch.experimental_liveOptions({ retry: true }));
  const set = useMutation(orpc.live.setEnabled.mutationOptions());
  const live = status.data?.live;
  const on = live?.enabled;
  const rest = on === true && live !== undefined ? restText[live.state] : undefined;
  return (
    <SettingsSwitchRow
      label={m.settings_live()}
      description={rest === undefined ? m.settings_live_detail() : rest()}
      checked={on}
      disabled={set.isPending}
      onCheckedChange={(checked) => set.mutate({ enabled: checked })}
      error={set.error}
    >
      {on === true ? <ModelPanel role="live" compact /> : null}
    </SettingsSwitchRow>
  );
}
