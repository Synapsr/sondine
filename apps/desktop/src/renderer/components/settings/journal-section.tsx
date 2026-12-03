import { Button } from "@sondine/ui/components/button";
import { Switch } from "@sondine/ui/components/switch";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { errorMessage, orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { ModelPanel } from "../models/model-panel";
import { SettingsGroup, SettingsRow } from "./settings-rows";

// « Journal du jour » (ADR 028): the switch, what it does and where it runs;
// who writes it, in one line (Téo, 2026-12-03: « pas très clair »): « Écrit
// par Claude · <the model it uses> » when the user turned Claude on in IA
// (ADR 027, ADR 063), with this Mac's model below as the fallback, or
// « Écrit par ce Mac » with that model as the writer; « Changer » leads to
// IA; once, for whoever had chosen
// Claude here before that choice moved, that it did; and the Mac's model,
// downloaded only when the user starts it, which writes too while Claude
// does not answer.

export function JournalSection() {
  const queryClient = useQueryClient();
  const day = useQuery(orpc.journal.day.queryOptions({ input: {} }));
  const set = useMutation(
    orpc.journal.settings.mutationOptions({
      onSuccess: () => void queryClient.invalidateQueries({ queryKey: orpc.journal.key() }),
    }),
  );
  const state = day.data?.state;
  // The model core writes with: the one chosen for the journal in IA, else the one recommended (journal-layer.ts).
  const chat = useQuery(orpc.chat.status.queryOptions());
  const choice = chat.data?.journalChoice;
  // The journal's provider: the one chosen in IA, else Claude (ADR 063).
  const providerId = choice?.provider ?? "claude";
  const journalProvider = chat.data?.providers?.find((provider) => provider.id === providerId);
  const providerName =
    chat.data?.available.find((provider) => provider.id === providerId)?.name ?? "Claude";
  const models = journalProvider?.models ?? [];
  const modelId =
    choice !== null && choice !== undefined
      ? choice.model
      : (models.find((model) => model.recommendation === "recommended")?.id ?? "sonnet");
  const modelName =
    models.find((model) => model.id === modelId)?.name ??
    modelId.charAt(0).toUpperCase() + modelId.slice(1);
  const byClaude = state?.writer === "claude";
  const on = state?.enabled;
  const aiPage = (children: string) => (
    <Link
      to="/settings/$page"
      params={{ page: "ai" }}
      className="corner-xs underline underline-offset-4 focus-ring"
    >
      {children}
    </Link>
  );
  return (
    <div className="flex max-w-[40rem] flex-col gap-l">
      <SettingsGroup>
        <SettingsRow
          label={m.settings_journal()}
          description={
            set.error === null ? (
              m.settings_journal_detail()
            ) : (
              <span role="alert" className="text-error">
                {errorMessage(set.error)}
              </span>
            )
          }
          control={
            <Switch
              aria-label={m.settings_journal()}
              checked={on ?? false}
              disabled={on === undefined || set.isPending}
              onCheckedChange={(checked) => set.mutate({ enabled: checked })}
            />
          }
        />
      </SettingsGroup>
      {on !== true || state === undefined ? null : (
        <div className="flex flex-col gap-xs text-body-s">
          {state.writerMoved ? (
            // Once, for whoever had chosen Claude here: the choice moved, and they are on this Mac now.
            <div role="status" className="flex flex-col gap-xs corner-s bg-neutral-2 p-s">
              <p>{m.settings_journal_writer_moved()}</p>
              <div className="flex items-center gap-s">
                {aiPage(m.settings_journal_open_ai())}
                <Button
                  variant="ghost"
                  className="px-xs py-zero"
                  isPending={set.isPending}
                  onClick={() => set.mutate({ writerMovedSeen: true })}
                >
                  {m.settings_journal_writer_moved_ok()}
                </Button>
              </div>
            </div>
          ) : null}
          {state.writerAwaitsYes && !byClaude ? (
            <p className="text-cte-text-muted">
              {m.settings_journal_awaits()} {aiPage(m.settings_journal_open_ai())}
            </p>
          ) : (
            <div className="flex flex-col">
              <p>
                {byClaude
                  ? m.settings_journal_written_by({ provider: providerName, model: modelName })
                  : m.settings_journal_written_device()}{" "}
                {aiPage(m.settings_journal_change())}
              </p>
              {byClaude ? (
                <p className="text-cte-text-muted">{m.settings_journal_meanwhile()}</p>
              ) : null}
            </div>
          )}
        </div>
      )}
      {/* This Mac's model writes when Claude is not chosen; with Claude, it is the fallback. */}
      {on !== true ? null : byClaude ? (
        <section className="flex flex-col gap-xs">
          <h3 className="text-body-s text-cte-text-muted">{m.settings_journal_fallback()}</h3>
          <ModelPanel role="journal" compact />
        </section>
      ) : (
        <ModelPanel role="journal" compact />
      )}
    </div>
  );
}
