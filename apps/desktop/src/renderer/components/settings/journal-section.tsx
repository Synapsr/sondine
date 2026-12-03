import { Button } from "@sondine/ui/components/button";
import { Switch } from "@sondine/ui/components/switch";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { errorMessage, orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { ModelPanel } from "../models/model-panel";
import { SettingsGroup, SettingsRow } from "./settings-rows";

// « Journal du jour » (ADR 028): the switch, what it does and where it runs;
// who writes it, in one line: the user's Claude when they turned on the
// discussion with it in Agents (ADR 027, amended 2026-12-03), this Mac
// otherwise, a way to Agents to change it; once, for whoever had chosen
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
  const on = state?.enabled;
  const agents = (children: string) => (
    <Link
      to="/settings/$page"
      params={{ page: "agents" }}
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
                {agents(m.settings_journal_open_agents())}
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
          <p className="text-cte-text-muted">
            {state.writer === "claude"
              ? m.settings_journal_by_claude()
              : state.writerAwaitsYes
                ? m.settings_journal_awaits()
                : m.settings_journal_by_device()}{" "}
            {agents(m.settings_journal_open_agents())}
          </p>
        </div>
      )}
      {/* This Mac's model writes when Claude is not chosen, and meanwhile when it does not answer. */}
      {on === true ? <ModelPanel role="journal" compact /> : null}
    </div>
  );
}
