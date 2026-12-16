import { Button } from "@sondine/ui/components/button";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { screenRefused } from "../../../shared/annotation";
import { ModelPanel } from "../models/model-panel";
import { drawKeyLabel } from "./annotation-draw-key-row";
import { SettingsSwitchRow } from "./settings-rows";

// « Annoter pendant un appel » (ADR 065): the switch, which asks macOS for
// Screen Recording when it is turned on and stays off until it is granted;
// where to grant it when refused; and the live model, offered for the cue
// words (« regardez ici »).

export function AnnotationSection() {
  const queryClient = useQueryClient();
  const status = useQuery(orpc.annotation.status.queryOptions());
  const set = useMutation(
    orpc.annotation.setEnabled.mutationOptions({
      onSuccess: (next) => queryClient.setQueryData(orpc.annotation.status.queryKey(), next),
    }),
  );
  const openSettings = useMutation(orpc.annotation.openScreenSettings.mutationOptions());
  const current = set.data ?? status.data;
  const on = current?.enabled;
  const refused = screenRefused(current, set.isSuccess);
  const detail =
    current?.drawKey == null
      ? m.settings_annotation_detail_no_draw()
      : m.settings_annotation_detail({ key: drawKeyLabel(current.drawKey) });
  return (
    <SettingsSwitchRow
      label={m.settings_annotation()}
      description={refused ? m.settings_annotation_screen_refused() : detail}
      checked={on}
      disabled={set.isPending}
      onCheckedChange={(checked) => set.mutate({ enabled: checked })}
      error={set.error}
    >
      {refused ? (
        <Button variant="ghost" onClick={() => openSettings.mutate({})}>
          {m.settings_annotation_open_settings()}
        </Button>
      ) : null}
      {on === true ? (
        <>
          <p className="text-body-s text-cte-text-muted">{m.settings_annotation_cue_words()}</p>
          <ModelPanel role="live" compact />
        </>
      ) : null}
    </SettingsSwitchRow>
  );
}
