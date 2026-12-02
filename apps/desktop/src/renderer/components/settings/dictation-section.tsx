import { Button } from "@sondine/ui/components/button";
import { Switch } from "@sondine/ui/components/switch";
import { PlusIcon } from "@sondine/ui/icon";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { errorMessage, orpc } from "../../core/orpc";
import { dayOf } from "../../lib/day";
import { clock, dayTitle } from "../../lib/labels";
import { Loading } from "../shell/loading-screen";
import { m } from "../../paraglide/messages.js";
import { SettingsSwitchRow } from "./settings-rows";
import { AppIcon } from "../shell/app-icon";

// « Dictées » (ADR 020): every app seen listening to the microphone outside a
// call, the known dictation apps installed that have not yet, and the apps the
// user added (« Ajouter une app… », an open panel on /Applications), each with
// a switch for whether what is said to it is a dictation. A
// dictation goes in its own lane, is transcribed by the small model with one
// voice, and its voice is never identified. A change applies to what is
// grouped from now on.

export function DictationSection() {
  const queryClient = useQueryClient();
  const apps = useQuery(orpc.dictation.apps.queryOptions());
  const set = useMutation(
    orpc.dictation.setApp.mutationOptions({
      onSuccess: (data) => queryClient.setQueryData(orpc.dictation.apps.queryKey(), data),
    }),
  );
  const setText = useMutation(
    orpc.dictation.setText.mutationOptions({
      onSuccess: (data) => queryClient.setQueryData(orpc.dictation.apps.queryKey(), data),
    }),
  );
  const error = set.error ?? setText.error;
  const today = dayOf(Date.now());
  const add = async () => {
    const picked = await window.sondine?.pickApp();
    if (picked === null || picked === undefined) return;
    set.mutate({ bundleId: picked.bundleId, name: picked.name, dictation: true });
  };
  return (
    <div className="flex max-w-[40rem] flex-col gap-s">
      {apps.data === undefined ? (
        apps.isError ? (
          <p role="alert" className="text-body-s text-error">
            {errorMessage(apps.error)}
          </p>
        ) : (
          <Loading />
        )
      ) : apps.data.apps.length === 0 ? (
        <p className="text-body-s text-cte-text-muted">{m.settings_dictation_none()}</p>
      ) : (
        <ul className="flex flex-col [&>*+*]:border-t [&>*+*]:border-neutral-3">
          {apps.data.apps.map((app) => (
            <li key={app.bundleId} className="flex flex-wrap items-center gap-s py-m">
              {/* As tall as its name and its line (Téo, 2026-12-02). */}
              <AppIcon app={{ bundleId: app.bundleId }} name={app.name} className="size-xl" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{app.name}</span>
                {/* When it last listened: « Aujourd'hui · 14:22 ». */}
                <span className="text-body-xs text-cte-text-muted">
                  {app.lastListenedAtMs === null
                    ? m.settings_dictation_not_yet()
                    : [
                        dayTitle(dayOf(app.lastListenedAtMs), today),
                        clock(app.lastListenedAtMs),
                      ].join(" · ")}
                </span>
              </span>
              <Switch
                aria-label={m.settings_dictation_switch({ app: app.name })}
                checked={app.dictation}
                disabled={set.isPending}
                onCheckedChange={(checked) =>
                  set.mutate({ bundleId: app.bundleId, dictation: checked })
                }
              />
              {app.text === null || !app.dictation ? null : (
                // Under its app, as a row of its own, indented to the app's name.
                <div className="w-full ps-[calc(var(--space-xl)+var(--space-s))]">
                  <SettingsSwitchRow
                    label={m.settings_dictation_text({ app: app.name })}
                    description={m.settings_dictation_text_detail({ app: app.name })}
                    checked={app.text}
                    disabled={setText.isPending}
                    onCheckedChange={(on) => setText.mutate({ bundleId: app.bundleId, on })}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {window.sondine === undefined ? null : (
        <Button
          variant="secondary"
          className="self-start"
          disabled={set.isPending}
          onClick={() => void add()}
        >
          <PlusIcon />
          {m.settings_dictation_add()}
        </Button>
      )}
      {error === null ? null : (
        <p role="alert" className="text-body-s text-error">
          {errorMessage(error)}
        </p>
      )}
    </div>
  );
}
