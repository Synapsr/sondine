import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { SettingsSwitchRow } from "./settings-rows";

/** « Reconnaître les voix » (ADR 012), with what on and off mean. */
export function RecognitionSwitch() {
  const queryClient = useQueryClient();
  const recognition = useQuery(orpc.people.recognition.queryOptions());
  const set = useMutation(
    orpc.people.setRecognition.mutationOptions({
      onSuccess: async (next) => {
        queryClient.setQueryData(orpc.people.recognition.queryKey(), next);
        await Promise.all([
          // Off deletes the voice read too (ADR 034).
          queryClient.invalidateQueries({ queryKey: orpc.voiceRead.key() }),
          queryClient.invalidateQueries({ queryKey: orpc.episodes.key() }),
          queryClient.invalidateQueries({ queryKey: orpc.search.key() }),
          queryClient.invalidateQueries({ queryKey: orpc.people.key() }),
        ]);
      },
    }),
  );
  const on = recognition.data?.on;
  const error = recognition.error ?? set.error;
  return (
    <SettingsSwitchRow
      label={m.settings_recognition()}
      description={
        on === undefined
          ? undefined
          : on
            ? m.settings_recognition_on()
            : m.settings_recognition_off()
      }
      checked={on}
      disabled={set.isPending}
      onCheckedChange={(checked) => set.mutate({ on: checked })}
      error={error}
    />
  );
}
