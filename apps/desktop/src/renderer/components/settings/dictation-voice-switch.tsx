import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { SettingsSwitchRow } from "./settings-rows";

/**
 * « Apprendre ma voix depuis mes dictées » (ADR 030): off by default, and
 * only while voices are recognized at all.
 */
export function DictationVoiceSwitch() {
  const queryClient = useQueryClient();
  const recognition = useQuery(orpc.people.recognition.queryOptions());
  const learning = useQuery(orpc.people.dictationLearning.queryOptions());
  const set = useMutation(
    orpc.people.setDictationLearning.mutationOptions({
      onSuccess: async (next) => {
        queryClient.setQueryData(orpc.people.dictationLearning.queryKey(), next);
        // What is recognized changes with the user's references.
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: orpc.episodes.key() }),
          queryClient.invalidateQueries({ queryKey: orpc.search.key() }),
          queryClient.invalidateQueries({ queryKey: orpc.people.key() }),
        ]);
      },
    }),
  );
  const on = learning.data?.on;
  const error = learning.error ?? set.error;
  return (
    <SettingsSwitchRow
      label={m.settings_voice_dictations()}
      description={
        on === undefined
          ? undefined
          : on
            ? m.settings_voice_dictations_on()
            : m.settings_voice_dictations_off()
      }
      checked={on}
      disabled={recognition.data?.on !== true || set.isPending}
      onCheckedChange={(checked) => set.mutate({ on: checked })}
      error={error}
    />
  );
}
