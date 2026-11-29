import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { SettingsSwitchRow } from "./settings-rows";

/** « Ouvrir l'encoche au survol » (ADR 025): on by default; off, a click opens it. */
export function NotchSwitch() {
  const queryClient = useQueryClient();
  const notch = useQuery(orpc.calls.notch.queryOptions());
  const set = useMutation(
    orpc.calls.setNotch.mutationOptions({
      onSuccess: (next) => queryClient.setQueryData(orpc.calls.notch.queryKey(), next),
    }),
  );
  const on = notch.data?.openOnHover;
  const error = notch.error ?? set.error;
  return (
    <SettingsSwitchRow
      label={m.settings_notch_hover()}
      description={
        on === undefined
          ? undefined
          : on
            ? m.settings_notch_hover_on()
            : m.settings_notch_hover_off()
      }
      checked={on}
      disabled={set.isPending}
      onCheckedChange={(checked) => set.mutate({ openOnHover: checked })}
      error={error}
    />
  );
}
