import type { ChatChoice, ChatProvider, ChatStatus } from "@sondine/api";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogPopup,
  AlertDialogTitle,
} from "@sondine/ui/components/alert-dialog";
import { Button } from "@sondine/ui/components/button";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { initialChoice, ModelPicker } from "../chat/model-picker";
import { ConsentPoints } from "../shell/consent-points";
import { InfoLabel, SettingsGroup, SettingsRow, SettingsSwitchRow } from "./settings-rows";

// Settings ▸ IA (ADR 063), Claude working for Sondine (ADR 027): the user's
// Claude answering in « Demander » and writing the journal, off until Téo
// agrees to what leaves the Mac; then who is signed in to Claude Code, from
// which folder behind its « i », a way to check again after signing in or
// updating, the journal's model and the one « Demander » starts from.
// « Retrier mes engagements avec Claude » is its own section, the page's
// last (Téo, 2026-12-03: rare). It lives on this page only: Agents is what
// reads Sondine from outside.

/** Who is signed in to Claude Code, as the discussions and the journal show it. */
export function accountLine(provider: ChatProvider): string | null {
  const account = provider.account;
  if (provider.state !== "ready" || account === null) return null;
  const email = account.email ?? "—";
  const who =
    account.kind === "api-key"
      ? m.chat_api_key({ email })
      : account.kind === "cloud"
        ? m.chat_cloud_account({ email })
        : account.plan === null
          ? email
          : m.chat_account_plan({ email, plan: account.plan });
  return m.chat_account({ account: who, version: provider.version ?? "?" });
}

/** What keeps Claude Code from answering, if anything. */
export function problemLine(provider: ChatProvider): string | null {
  switch (provider.state) {
    case "ready":
      return null;
    case "missing":
      return m.chat_provider_missing();
    case "signed-out":
      return m.chat_provider_signed_out();
    case "unsupported":
      return m.chat_provider_unsupported();
    case "failed":
      return m.chat_provider_failed();
  }
}

/** Turning the discussion on or off; on keeps what core answers, off forgets every discussion. */
function useSetChatEnabled(onDone: () => void = () => {}) {
  const queryClient = useQueryClient();
  return useMutation(
    orpc.chat.setEnabled.mutationOptions({
      onSuccess: (next) => {
        queryClient.setQueryData(orpc.chat.status.queryKey(), next);
        onDone();
        // Off forgets every discussion: the window forgets them too.
        if (!next.enabled) queryClient.removeQueries({ queryKey: orpc.chat.watch.key() });
      },
    }),
  );
}

/**
 * Where what leaves goes, for the kind of account detection found (ADR 063):
 * Anthropic with a subscription or an API key, the cloud platform that runs
 * Claude otherwise; both while detection has not answered.
 */
export function leavesPoint(provider: ChatProvider | null): string {
  switch (provider?.state === "ready" ? provider.account?.kind : undefined) {
    case "personal":
    case "business":
      return m.chat_point_leaves();
    case "api-key":
      return m.chat_point_leaves_api_key();
    case "cloud":
      return m.chat_point_leaves_cloud();
    default:
      return m.chat_point_leaves_unknown();
  }
}

/**
 * What Anthropic does with what leaves, for the kind of account detection
 * found (ADR 063); every case while it has not answered. Told, not bound:
 * the yes is to the dialog's version, whatever the account.
 */
export function trainingPoint(provider: ChatProvider | null): string {
  switch (provider?.state === "ready" ? provider.account?.kind : undefined) {
    case "personal":
      return m.chat_point_training_personal();
    case "business":
    case "api-key":
      return m.chat_point_training_business();
    case "cloud":
      return m.chat_point_training_cloud();
    default:
      return m.chat_point_training_all();
  }
}

/**
 * What leaves the Mac, said before the discussion turns on (ADR 027): from
 * Settings and from the agent panel's empty state alike.
 */
export function ChatConfirmDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const setEnabled = useSetChatEnabled(() => onOpenChange(false));
  const status = useQuery(orpc.chat.status.queryOptions());
  const provider = status.data?.providers?.[0] ?? null;
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogTitle>{m.chat_confirm_title()}</AlertDialogTitle>
        <AlertDialogDescription
          render={
            <ConsentPoints
              points={[
                leavesPoint(provider),
                trainingPoint(provider),
                m.chat_point_journal(),
                m.chat_point_limits(),
                m.chat_point_back(),
              ]}
              details={<p>{m.chat_confirm_description()}</p>}
            />
          }
        />
        {setEnabled.error === null ? null : (
          <p role="alert" className="text-body-s text-error">
            {errorMessage(setEnabled.error)}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogClose>{m.cancel()}</AlertDialogClose>
          <Button
            isPending={setEnabled.isPending}
            onClick={() => setEnabled.mutate({ enabled: true })}
          >
            {m.chat_confirm()}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

export function ChatSection() {
  const queryClient = useQueryClient();
  const status = useQuery(orpc.chat.status.queryOptions());
  const [confirming, setConfirming] = useState(false);
  const store = (next: ChatStatus) => queryClient.setQueryData(orpc.chat.status.queryKey(), next);
  const setEnabled = useSetChatEnabled();
  const refresh = useMutation({
    mutationFn: () => orpc.chat.status.call({ refresh: true }),
    onSuccess: store,
  });
  const enabled = status.data?.enabled;
  const provider = status.data?.providers?.[0] ?? null;
  const error = status.error ?? setEnabled.error ?? refresh.error;

  return (
    <div className="flex max-w-[40rem] flex-col gap-m">
      <SettingsGroup title={m.chat_part_title()}>
        <SettingsSwitchRow
          label={m.chat_access()}
          info={m.chat_access_info()}
          description={
            enabled === undefined ? undefined : enabled ? m.chat_access_on() : m.chat_access_off()
          }
          checked={enabled}
          disabled={setEnabled.isPending}
          onCheckedChange={(checked) =>
            checked ? setConfirming(true) : setEnabled.mutate({ enabled: false })
          }
        />
        {enabled !== true || provider === null ? null : (
          // Who answers, as Settings' rows are (Téo, 2026-12-03): the account, what keeps it
          // from answering if anything, and the folder it was read from behind its « i ».
          <SettingsRow
            label={
              provider.home === null ? (
                (accountLine(provider) ?? m.chat_account_unknown())
              ) : (
                <InfoLabel info={m.chat_home({ home: provider.home })}>
                  {accountLine(provider) ?? m.chat_account_unknown()}
                </InfoLabel>
              )
            }
            description={
              // Each on its own condition: Claude's problem, and a build without the relay.
              problemLine(provider) === null && status.data?.canRead !== false ? undefined : (
                <span className="flex flex-col text-error">
                  {problemLine(provider) === null ? null : <span>{problemLine(provider)}</span>}
                  {status.data?.canRead === false ? <span>{m.chat_no_relay()}</span> : null}
                </span>
              )
            }
            control={
              <Button
                variant="secondary"
                isPending={refresh.isPending}
                onClick={() => refresh.mutate()}
              >
                {m.chat_refresh()}
              </Button>
            }
          />
        )}
        {enabled === true && provider?.state === "ready" && status.data !== undefined ? (
          <ModelRows provider={provider} status={status.data} />
        ) : null}
      </SettingsGroup>
      {enabled === true && status.data?.journalAccepted === false ? (
        // Turned on before the journal went with it: nothing goes until the user agrees.
        <div className="flex flex-col items-start gap-xs text-body-s">
          <p>{m.chat_journal_awaits()}</p>
          <Button variant="secondary" onClick={() => setConfirming(true)}>
            {m.chat_journal_accept()}
          </Button>
        </div>
      ) : null}
      {error === null ? null : (
        <p role="alert" className="text-body-s text-error">
          {errorMessage(error)}
        </p>
      )}
      <ChatConfirmDialog open={confirming} onOpenChange={setConfirming} />
    </div>
  );
}

/**
 * The journal's model, while Claude writes it, and the one « Demander »
 * starts from (ADR 063): the models the CLI offers, Sonnet ★ until the user
 * chose. « S'il ne répond pas : ce Mac » under the journal's, the fallback.
 */
function ModelRows({ provider, status }: { provider: ChatProvider; status: ChatStatus }) {
  const queryClient = useQueryClient();
  const store = {
    onSuccess: (next: ChatStatus) => queryClient.setQueryData(orpc.chat.status.queryKey(), next),
  };
  const setJournal = useMutation(orpc.chat.setJournalChoice.mutationOptions(store));
  const setAsk = useMutation(orpc.chat.setChoice.mutationOptions(store));
  // The journal's own choice, else the recommended model; « Demander »'s last, else the same.
  const journal = initialChoice(provider, status.journalChoice);
  const ask = initialChoice(provider, status.choice);
  const error = setJournal.error ?? setAsk.error;
  const picker = (
    choice: ChatChoice | null,
    mutate: (input: { choice: ChatChoice }) => void,
    pending: boolean,
  ) =>
    choice === null ? null : (
      <ModelPicker
        place="row"
        provider={provider}
        choice={choice}
        disabled={pending}
        onChange={(next) => mutate({ choice: next })}
      />
    );
  return (
    <>
      {status.journalAccepted ? (
        <SettingsRow
          anchor="journal-model"
          label={m.ai_journal_model()}
          description={m.ai_journal_fallback()}
          control={picker(journal, setJournal.mutate, setJournal.isPending)}
        />
      ) : null}
      <SettingsRow
        anchor="ask-model"
        label={m.ai_ask_model()}
        description={
          error === null ? undefined : (
            <span role="alert" className="text-error">
              {errorMessage(error)}
            </span>
          )
        }
        control={picker(ask, setAsk.mutate, setAsk.isPending)}
      />
    </>
  );
}

/** The page's last section: the sort, while Claude writes the journal. */
export function SortAgainSection() {
  const status = useQuery(orpc.chat.status.queryOptions());
  if (status.data?.enabled !== true || status.data.journalAccepted !== true) return null;
  return (
    <div className="flex max-w-[40rem] flex-col">
      <SweepRow />
    </div>
  );
}

/**
 * « Retrier mes engagements avec Claude » (Téo, 2026-12-03): every
 * conversation since the journal's first, written again by the user's
 * Claude, never on its own. Before, what it costs; then how far it is, to
 * pause and resume; it waits while Claude does not answer.
 */
function SweepRow() {
  const queryClient = useQueryClient();
  const sweep = useQuery(
    orpc.journal.sweep.queryOptions({
      refetchInterval: (query) =>
        query.state.data?.state === "running" || query.state.data?.state === "waiting"
          ? 5_000
          : false,
    }),
  );
  const set = useMutation(
    orpc.journal.setSweep.mutationOptions({
      onSuccess: (next) => queryClient.setQueryData(orpc.journal.sweep.queryKey(), next),
    }),
  );
  const data = sweep.data;
  if (data === undefined) return null;
  const action = (label: string, next: "start" | "pause" | "resume" | "retry" | "end") => (
    <Button
      variant="secondary"
      isPending={set.isPending}
      onClick={() => set.mutate({ action: next })}
    >
      {label}
    </Button>
  );
  const line =
    data.state === "idle"
      ? m.sweep_estimate({
          total: String(data.total),
          requests: String(data.requests),
          minutes: String(data.minutes),
        })
      : data.state === "done"
        ? m.sweep_done({ done: String(data.done) })
        : m.sweep_progress({ done: String(data.done), total: String(data.total) });
  return (
    <SettingsRow
      label={<InfoLabel info={m.sweep_info()}>{m.sweep_title()}</InfoLabel>}
      description={
        <span className="flex flex-col gap-xxs">
          <span>{line}</span>
          {data.state === "waiting" ? <span>{m.sweep_waiting()}</span> : null}
          {data.state !== "idle" && data.state !== "done" && data.briefs > 0 ? (
            <span>{m.sweep_briefs({ briefs: String(data.briefs) })}</span>
          ) : null}
          {data.state !== "idle" && data.state !== "done" && data.doneChecks > 0 ? (
            <span>{m.sweep_done_checks({ pairs: String(data.doneChecks) })}</span>
          ) : null}
          {data.state !== "idle" && data.failed > 0 ? (
            <span>{m.sweep_failed({ failed: String(data.failed) })}</span>
          ) : null}
          {set.error === null ? null : (
            <span role="alert" className="text-error">
              {errorMessage(set.error)}
            </span>
          )}
        </span>
      }
      control={
        <span className="flex gap-xxs">
          {data.state !== "idle" && data.failed > 0 ? action(m.sweep_retry(), "retry") : null}
          {data.state === "idle"
            ? action(m.sweep_start(), "start")
            : data.state === "paused"
              ? action(m.sweep_resume(), "resume")
              : data.state === "done"
                ? action(m.sweep_end(), "end")
                : action(m.sweep_pause(), "pause")}
        </span>
      }
    />
  );
}
