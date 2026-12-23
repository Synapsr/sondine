import type {
  ChatChoice,
  ChatOtherProvider,
  ChatProvider,
  ChatProviderId,
  ChatStatus,
} from "@sondine/api";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogPopup,
  AlertDialogTitle,
} from "@sondine/ui/components/alert-dialog";
import { Button } from "@sondine/ui/components/button";
import { Separator } from "@sondine/ui/components/separator";
import { Switch } from "@sondine/ui/components/switch";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { m } from "../../paraglide/messages.js";
import { initialChoice, ModelPicker } from "../chat/model-picker";
import { ConsentPoints } from "../shell/consent-points";
import { InfoLabel, InfoTip, SettingsGroup, SettingsRow } from "./settings-rows";
import { forgetDiscussions } from "../chat/discussion-copies";
import { discussionCopies } from "../chat/discussion-follow";

// Settings ▸ IA (ADR 063), Claude working for Sondine (ADR 027): the user's
// Claude answering in « Demander » and writing the journal, off until Téo
// agrees to what leaves the Mac; then who is signed in to Claude Code, from
// which folder behind its « i », a way to check again after signing in or
// updating, the journal's model and the one « Demander » starts from.
// « Retrier mes engagements avec Claude » is its own section, the page's
// last (Téo, 2026-12-03: rare). It lives on this page only: Agents is what
// reads Sondine from outside.

/** Who is signed in to the provider's CLI (Claude Code, Codex), as the discussions and the journal show it. */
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
  const version = provider.version ?? "?";
  return isCodex(provider)
    ? m.ai_codex_account({ account: who, version })
    : m.chat_account({ account: who, version });
}

/** The real Codex, not the flow lab's. */
function isCodex(provider: ChatProvider): boolean {
  return provider.id === "codex" && provider.name === "Codex";
}

/** What keeps the provider's CLI (Claude Code, Codex, Antigravity) from answering, if anything. */
export function problemLine(provider: ChatProvider): string | null {
  const words = isCodex(provider)
    ? {
        missing: m.ai_codex_missing,
        signedOut: m.ai_codex_signed_out,
        unsupported: m.ai_codex_unsupported,
        failed: m.ai_codex_failed,
      }
    : provider.id === "antigravity"
      ? {
          missing: m.ai_antigravity_missing,
          signedOut: m.ai_antigravity_signed_out,
          unsupported: m.ai_antigravity_unsupported,
          failed: m.ai_antigravity_failed,
        }
      : {
          missing: m.chat_provider_missing,
          signedOut: m.chat_provider_signed_out,
          unsupported: m.chat_provider_unsupported,
          failed: m.chat_provider_failed,
        };
  switch (provider.state) {
    case "ready":
      return null;
    case "missing":
      return words.missing();
    case "signed-out":
      return words.signedOut();
    case "unsupported":
      return words.unsupported();
    case "failed":
      return words.failed();
  }
}

/** Antigravity ready: its version (it says no account before a pass). */
export function antigravityLine(provider: ChatProvider): string | null {
  return provider.id === "antigravity" && provider.state === "ready"
    ? m.ai_antigravity_ready({ version: provider.version ?? "?" })
    : null;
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
        if (!next.enabled) forgetDiscussions(queryClient, discussionCopies());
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
 * What Codex's dialog says (ADR 063): what a discussion and the journal
 * send to OpenAI, what OpenAI may do with it in one sentence true of every
 * account (Codex is not asked who is signed in before it is on), that the
 * agent only reads, and that what left stays sent.
 */
export function codexConsentPoints(): string[] {
  return [
    m.ai_codex_point_ask(),
    m.ai_codex_point_journal(),
    m.ai_codex_point_training(),
    m.chat_point_limits(),
    m.chat_point_back(),
  ];
}

/**
 * What Antigravity's dialog says (ADR 063): what a discussion and the
 * journal send to Google, what Google may do with it in one sentence true
 * of every account, that the agent only reads, and that what left stays sent.
 */
export function antigravityConsentPoints(): string[] {
  return [
    m.ai_antigravity_point_ask(),
    m.ai_antigravity_point_journal(),
    m.ai_antigravity_point_training(),
    m.chat_point_limits(),
    m.chat_point_back(),
  ];
}

/**
 * What leaves the Mac, said before the discussion turns on (ADR 027): from
 * Settings and from the agent panel's empty state alike.
 */
export function ChatConfirmDialog({
  open,
  onOpenChange,
  provider: id = "claude",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The provider turned on: Claude unless another is named. */
  provider?: ChatProviderId;
}) {
  const setEnabled = useSetChatEnabled(() => onOpenChange(false));
  const status = useQuery(orpc.chat.status.queryOptions());
  const provider = status.data?.providers?.find((candidate) => candidate.id === id) ?? null;
  const available = status.data?.available.find((candidate) => candidate.id === id);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        {available?.lab === true ? (
          // A development build's fake: its own few words, nothing leaves.
          <>
            <AlertDialogTitle>{m.ai_lab_confirm_title({ name: available.name })}</AlertDialogTitle>
            <AlertDialogDescription>{m.ai_lab_point()}</AlertDialogDescription>
          </>
        ) : id === "codex" ? (
          // Codex: « Demander » and the journal, to OpenAI (ADR 063).
          <>
            <AlertDialogTitle>{m.ai_codex_confirm_title()}</AlertDialogTitle>
            <AlertDialogDescription render={<ConsentPoints points={codexConsentPoints()} />} />
          </>
        ) : id === "antigravity" ? (
          // Antigravity: « Demander » and the journal, to Google (ADR 063).
          <>
            <AlertDialogTitle>{m.ai_antigravity_confirm_title()}</AlertDialogTitle>
            <AlertDialogDescription
              render={<ConsentPoints points={antigravityConsentPoints()} />}
            />
          </>
        ) : (
          <>
            <AlertDialogTitle>{m.chat_confirm_title()}</AlertDialogTitle>
            <AlertDialogDescription
              render={
                <ConsentPoints
                  points={[
                    leavesPoint(provider),
                    trainingPoint(provider),
                    m.chat_point_journal(),
                    m.chat_point_dictation(),
                    m.chat_point_limits(),
                    m.chat_point_back(),
                  ]}
                  details={<p>{m.chat_confirm_description()}</p>}
                />
              }
            />
          </>
        )}
        {setEnabled.error === null ? null : (
          <p role="alert" className="text-body-s text-error">
            {errorMessage(setEnabled.error)}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogClose>{m.cancel()}</AlertDialogClose>
          <Button
            isPending={setEnabled.isPending}
            onClick={() => setEnabled.mutate({ enabled: true, provider: id })}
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
  /** The provider whose dialog is open. */
  const [confirming, setConfirming] = useState<ChatProviderId | null>(null);
  const store = (next: ChatStatus) => queryClient.setQueryData(orpc.chat.status.queryKey(), next);
  const setEnabled = useSetChatEnabled();
  const refresh = useMutation({
    mutationFn: () => orpc.chat.status.call({ refresh: true }),
    onSuccess: store,
  });
  const enabled = status.data?.available.find((candidate) => candidate.id === "claude")?.enabled;
  const provider = status.data?.providers?.find((candidate) => candidate.id === "claude") ?? null;
  const ready = (status.data?.providers ?? []).filter((candidate) => candidate.state === "ready");
  const error = status.error ?? setEnabled.error ?? refresh.error;

  return (
    <div className="flex max-w-[40rem] flex-col gap-l">
      {/* The providers as T3 Code lists them (Téo, 2026-12-03): Claude, then the others found. */}
      <SettingsGroup title={m.ai_providers_title()}>
        <SettingsRow
          label={<InfoLabel info={m.chat_access_info()}>Claude</InfoLabel>}
          description={
            enabled !== true ? (
              m.ai_provider_off()
            ) : provider === null ? undefined : (
              // Who answers, what keeps it from answering, and a build without the relay.
              <span className="flex flex-col">
                {accountLine(provider) === null ? null : (
                  <span>
                    {provider.home === null ? (
                      accountLine(provider)
                    ) : (
                      <InfoLabel info={m.chat_home({ home: provider.home })}>
                        {accountLine(provider) ?? ""}
                      </InfoLabel>
                    )}
                  </span>
                )}
                {problemLine(provider) === null ? null : (
                  <span className="text-error">{problemLine(provider)}</span>
                )}
                {status.data?.canRead === false ? (
                  <span className="text-error">{m.chat_no_relay()}</span>
                ) : null}
              </span>
            )
          }
          control={
            <span className="flex items-center gap-s">
              {enabled === true && provider !== null && provider.state !== "ready" ? (
                <Button
                  variant="secondary"
                  isPending={refresh.isPending}
                  onClick={() => refresh.mutate()}
                >
                  {m.chat_refresh()}
                </Button>
              ) : null}
              <Switch
                aria-label={m.chat_access()}
                checked={enabled ?? false}
                disabled={enabled === undefined || setEnabled.isPending}
                onCheckedChange={(checked) =>
                  checked
                    ? setConfirming("claude")
                    : setEnabled.mutate({ enabled: false, provider: "claude" })
                }
              />
            </span>
          }
        />
        {(status.data?.available ?? [])
          .filter((candidate) => candidate.id !== "claude")
          .map((candidate) => {
            const detected = status.data?.providers?.find((one) => one.id === candidate.id);
            return (
              <SettingsRow
                key={candidate.id}
                label={candidate.name}
                description={
                  !candidate.enabled ? (
                    m.ai_provider_off()
                  ) : detected === undefined ? undefined : antigravityLine(detected) !== null ? (
                    // Its version: it says no account before a pass.
                    antigravityLine(detected)
                  ) : detected.refused ||
                    (detected.state === "ready" && detected.askProblem !== null) ? (
                    <span className="flex flex-col">
                      {accountLine(detected) === null ? null : <span>{accountLine(detected)}</span>}
                      {/* Sondine's check refused this version's tools (ADR 063): this Mac writes. */}
                      {detected.refused ? (
                        <span className="text-error">
                          {m.ai_codex_refused({ version: detected.version ?? "?" })}
                        </span>
                      ) : null}
                      {/* No code mode's host in its install: no « Demander », the journal goes on. */}
                      {detected.askProblem === null ? null : (
                        <span className="text-error">{m.ai_codex_no_ask()}</span>
                      )}
                    </span>
                  ) : (
                    (accountLine(detected) ?? problemLine(detected) ?? undefined)
                  )
                }
                control={
                  <span className="flex items-center gap-s">
                    {/* On, its yes to an older dialog: nothing goes to it until the user agrees again. */}
                    {candidate.enabled && !candidate.journalAccepted ? (
                      <Button variant="secondary" onClick={() => setConfirming(candidate.id)}>
                        {m.chat_journal_accept()}
                      </Button>
                    ) : null}
                    <Switch
                      aria-label={candidate.name}
                      checked={candidate.enabled}
                      disabled={setEnabled.isPending}
                      onCheckedChange={(checked) =>
                        checked
                          ? setConfirming(candidate.id)
                          : setEnabled.mutate({ enabled: false, provider: candidate.id })
                      }
                    />
                  </span>
                }
              />
            );
          })}
        <OtherProviderRows
          driven={(status.data?.available ?? []).map((candidate) => candidate.id)}
        />
      </SettingsGroup>
      {ready.length > 0 && status.data !== undefined ? (
        <SettingsGroup title={m.ai_defaults_title()} hint={<InfoTip info={m.ai_defaults_info()} />}>
          <ModelRows providers={ready} status={status.data} />
        </SettingsGroup>
      ) : null}
      {status.data?.enabled === true && status.data.journalAccepted === false ? (
        // Turned on before the journal went with it: nothing goes until the user agrees.
        <div className="flex flex-col items-start gap-xs text-body-s">
          <p>{m.chat_journal_awaits()}</p>
          <Button
            variant="secondary"
            onClick={() => setConfirming(status.data?.journalChoice?.provider ?? "claude")}
          >
            {m.chat_journal_accept()}
          </Button>
        </div>
      ) : null}
      {error === null ? null : (
        <p role="alert" className="text-body-s text-error">
          {errorMessage(error)}
        </p>
      )}
      <ChatConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        provider={confirming ?? "claude"}
      />
    </div>
  );
}

/** The other CLIs' names: their own, untranslated. */
const OTHER_NAMES: Record<ChatOtherProvider["id"], string> = {
  codex: "Codex",
  antigravity: "Antigravity",
  cursor: "Cursor",
  gemini: "Gemini CLI",
};

/** Coming each in a change of its own, confined (Téo, 2026-12-03); the others not supported, and why. */
const NOT_SUPPORTED: Partial<Record<ChatOtherProvider["id"], () => string>> = {
  gemini: m.ai_reason_gemini,
};

/** What a CLI says of itself, in a few words: found or not, its version, signed in or not. */
export function otherStatusLine(other: ChatOtherProvider): string {
  if (!other.installed) return m.ai_other_missing();
  return [
    m.ai_other_installed(),
    other.version,
    other.signedIn === null
      ? null
      : other.signedIn
        ? m.ai_other_signed_in()
        : m.ai_other_signed_out(),
  ]
    .filter((part) => part !== null)
    .join(" · ");
}

/**
 * The other AI CLIs on this Mac (ADR 063): their state, never a switch.
 * Cursor « Bientôt » (Codex and Antigravity, driven, have rows of their
 * own); the rest not supported, the reason behind the « i ».
 */
function OtherProviderRows({ driven }: { driven: readonly string[] }) {
  const others = useQuery(orpc.chat.others.queryOptions());
  return (
    <>
      {(others.data?.providers ?? [])
        // A provider this build drives has its own row, with its switch.
        .filter((other) => !driven.includes(other.id))
        .map((other) => {
          const reason = NOT_SUPPORTED[other.id];
          return (
            <SettingsRow
              key={other.id}
              label={OTHER_NAMES[other.id]}
              description={otherStatusLine(other)}
              control={
                <span className="text-body-s text-cte-text-muted">
                  {reason === undefined ? (
                    m.ai_soon()
                  ) : (
                    <InfoLabel info={reason()}>{m.ai_not_supported()}</InfoLabel>
                  )}
                </span>
              }
            />
          );
        })}
    </>
  );
}

/**
 * The journal's model, while Claude writes it, and the one « Demander »
 * starts from (ADR 063): the models the CLI offers, Sonnet ★ until the user
 * chose. « S'il ne répond pas : ce Mac » under the journal's, the fallback.
 */
function ModelRows({
  providers,
  status,
}: {
  providers: readonly ChatProvider[];
  status: ChatStatus;
}) {
  const queryClient = useQueryClient();
  const store = {
    onSuccess: (next: ChatStatus) => queryClient.setQueryData(orpc.chat.status.queryKey(), next),
  };
  const setJournal = useMutation(orpc.chat.setJournalChoice.mutationOptions(store));
  const setAsk = useMutation(orpc.chat.setChoice.mutationOptions(store));
  // The journal's choice among the providers agreed to for it: the one chosen is
  // never one without that yes (ADR 063).
  const journalProviders = providers.filter(
    (provider) =>
      status.available.find((candidate) => candidate.id === provider.id)?.journalAccepted === true,
  );
  // The provider core writes with, as it resolves it: shown as it is, never another in its place.
  const resolved = status.journalProvider;
  const writing = journalProviders.find((provider) => provider.id === resolved);
  const resolvedName =
    status.available.find((candidate) => candidate.id === resolved)?.name ?? resolved ?? "";
  const journal =
    writing === undefined
      ? resolved === null
        ? null
        : { provider: resolved, model: status.journalChoice?.model ?? "", effort: null }
      : initialChoice([writing], status.journalChoice);
  // « Demander » never offers a provider that cannot open a discussion (ADR 063).
  const discussing = providers.filter((provider) => provider.askProblem === null);
  const ask = initialChoice(discussing, status.choice);
  const error = setJournal.error ?? setAsk.error;
  const picker = (
    among: readonly ChatProvider[],
    choice: ChatChoice | null,
    mutate: (input: { choice: ChatChoice }) => void,
    pending: boolean,
  ) =>
    choice === null ? null : (
      <ModelPicker
        place="row"
        providers={among}
        choice={choice}
        unavailable={
          among.some((provider) => provider.id === choice.provider) ? null : resolvedName
        }
        disabled={pending}
        onChange={(next) => mutate({ choice: next })}
      />
    );
  return (
    <>
      {resolved !== null && (writing !== undefined || journalProviders.length > 0) ? (
        <SettingsRow
          anchor="journal-model"
          label={<InfoLabel info={m.ai_journal_default_info()}>{m.ai_journal_model()}</InfoLabel>}
          description={
            writing !== undefined && status.journalByProvider
              ? m.ai_journal_fallback()
              : m.ai_journal_unavailable({ provider: resolvedName })
          }
          control={picker(journalProviders, journal, setJournal.mutate, setJournal.isPending)}
        />
      ) : null}
      {discussing.length === 0 ? null : (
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
          control={picker(discussing, ask, setAsk.mutate, setAsk.isPending)}
        />
      )}
    </>
  );
}

/** The page's last section: the sort, while Claude writes the journal. */
export function SortAgainSection() {
  const status = useQuery(orpc.chat.status.queryOptions());
  if (status.data?.enabled !== true || status.data.journalAccepted !== true) return null;
  return (
    // Apart from the defaults above it (Téo, 2026-12-03), and last.
    <div className="flex max-w-[40rem] flex-col gap-m">
      <Separator decorative />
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
