import { useMutation, useQuery } from "@tanstack/react-query";
import { orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { PermissionNote, useNotificationPermission } from "./call-offers-section";
import { SettingsSwitchRow } from "./settings-rows";

// The agent that speaks first (ADR 027, amended 2026-12-03): a question to
// the user, off until they say yes. Its « i » says what is true of it: the
// note is worked out on this Mac with no model, and nothing is sent. Under
// it, once on, a macOS notification, within what macOS lets through.

export function ProactiveSection() {
  const state = useQuery(orpc.chat.proactive.experimental_liveOptions({ input: {}, retry: true }));
  // The new state comes back through the stream.
  const set = useMutation(orpc.chat.setProactive.mutationOptions());
  const permission = useNotificationPermission();
  const on = state.data?.enabled;
  return (
    <div className="flex flex-col gap-m">
      <SettingsSwitchRow
        label={m.proactive_question()}
        info={m.proactive_info()}
        checked={on}
        disabled={set.isPending}
        onCheckedChange={(checked) => set.mutate({ enabled: checked })}
        error={state.error ?? set.error}
      />
      {on === true ? (
        <div data-setting="proactive-notify">
          <SettingsSwitchRow
            label={m.proactive_notify()}
            checked={state.data?.notify}
            disabled={set.isPending}
            onCheckedChange={(checked) => set.mutate({ notify: checked })}
          >
            {state.data?.notify === true ? <PermissionNote permission={permission} /> : null}
          </SettingsSwitchRow>
        </div>
      ) : null}
    </div>
  );
}
