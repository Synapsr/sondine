import type {
  CloudEngine,
  ComputeBillingInput,
  ComputeBillingOutcome,
  ComputeQuota,
} from "@sondine/api";
import { Badge } from "@sondine/ui/components/badge";
import { Button } from "@sondine/ui/components/button";
import { Meter, MeterLabel, MeterValue } from "@sondine/ui/components/meter";
import { ToggleGroup, ToggleGroupItem } from "@sondine/ui/components/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@sondine/ui/components/tooltip";
import { ArrowRightIcon, CheckIcon } from "@sondine/ui/icon";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { CLOUD_WAITLIST_URL } from "../../../shared/cloud";
import { errorMessage, orpc } from "../../core/orpc";
import { useLocale } from "../../i18n/locale";
import { m } from "../../paraglide/messages.js";
import { getLocale } from "../../paraglide/runtime.js";
import { SKY_PLUM, SkySurface } from "../welcome/sky-surface";
import { SettingsGroup, SettingsRow } from "./settings-rows";

// The Cloud's plan, from the app (ADR 047): the trial, the Founder plan, this
// period's hours and the top-ups. Paying, the card, invoices and cancelling
// happen on Stripe's pages, in the browser; this Mac only asks its server for
// the page. Once one is open, the plan is read again every few seconds, and
// when the window comes back, until it changes.

/** How long the plan is read again after a Stripe page opened. */
const WAIT_MS = 15 * 60_000;
const POLL_MS = 5_000;

const billingText: Record<Exclude<ComputeBillingOutcome, "opened">, () => string> = {
  "not-allowed": () => m.cloud_not_allowed(),
  unavailable: () => m.cloud_unavailable(),
  closed: () => m.cloud_closed(),
  mismatch: () => m.compute_mismatch(),
};

/**
 * The wave, asked of the server only on a screen the user opened by choosing
 * the Cloud (ADR 047): never on a page that merely could show it.
 */
function useWave(enabled = true) {
  return useQuery({
    ...orpc.compute.wave.queryOptions(),
    retry: false,
    staleTime: 60_000,
    enabled,
  });
}

/** Whether the wave is full: its trial's button waits for the next one. */
export function useWaveFull(enabled: boolean): boolean {
  return useWave(enabled).data?.full === true;
}

/** How full the wave is, as a share of its real places; nothing when there is none. */
export function WaveGauge() {
  const wave = useWave();
  if (wave.data == null) return null;
  const { percent, full } = wave.data;
  return (
    <div className="sondine-fade-in flex flex-col gap-xs">
      <Meter value={percent} high={99} aria-label={m.cloud_wave()}>
        <MeterLabel>{full ? m.cloud_wave_full() : m.cloud_wave()}</MeterLabel>
        <MeterValue>{() => m.cloud_wave_taken({ percent: String(percent) })}</MeterValue>
      </Meter>
      {full ? (
        <p className="text-body-s text-cte-text-muted">
          {m.cloud_wave_full_detail()}{" "}
          <a className="underline" href={CLOUD_WAITLIST_URL} target="_blank" rel="noreferrer">
            {m.cloud_wave_notify()}
          </a>
        </p>
      ) : null}
    </div>
  );
}

/** Each way the Cloud transcribes, named by what it changes (ADR 066). */
const engineText: Record<
  CloudEngine,
  { readonly label: () => string; readonly info: () => string }
> = {
  efficient: {
    label: () => m.cloud_engine_efficient(),
    info: () => m.cloud_engine_efficient_info(),
  },
  multilingual: {
    label: () => m.cloud_engine_multilingual(),
    info: () => m.cloud_engine_multilingual_info(),
  },
};

/**
 * How the Cloud transcribes, on a server that runs both engines (ADR 066):
 * asked of the server only while this page shows, and nothing when it runs
 * one. Each choice says the rest under the pointer, and an engine that counts
 * more than its hours says how much, as the server counts it.
 */
export function CloudEngineRow() {
  const times = new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 2 });
  const queryClient = useQueryClient();
  const engines = useQuery({
    ...orpc.compute.engines.queryOptions(),
    retry: false,
    staleTime: 60_000,
  });
  const set = useMutation(
    orpc.compute.setEngine.mutationOptions({
      onSuccess: (next) => queryClient.setQueryData(orpc.compute.engines.queryKey(), next),
    }),
  );
  const offer = engines.data;
  if (offer === undefined || offer.offered.length < 2) return null;
  return (
    <div className="sondine-fade-in">
      <SettingsGroup>
        <SettingsRow
          label={m.cloud_engine()}
          control={
            <ToggleGroup<CloudEngine>
              aria-label={m.cloud_engine()}
              value={[offer.chosen]}
              disabled={set.isPending}
              onValueChange={([next]) => {
                if (next === undefined || next === offer.chosen) return;
                set.mutate({ engine: next });
              }}
            >
              {offer.offered.map((engine) => {
                const weight = offer.weights[engine] ?? 1;
                const counted = weight === 1 ? null : times.format(weight);
                return (
                  <Tooltip key={engine}>
                    <TooltipTrigger render={<ToggleGroupItem<CloudEngine> value={engine} />}>
                      {counted === null
                        ? engineText[engine].label()
                        : m.cloud_engine_weighted({
                            label: engineText[engine].label(),
                            weight: counted,
                          })}
                    </TooltipTrigger>
                    <TooltipPopup className="max-w-[20rem]">
                      {engineText[engine].info()}
                      {counted === null ? null : ` ${m.cloud_engine_weight({ weight: counted })}`}
                    </TooltipPopup>
                  </Tooltip>
                );
              })}
            </ToggleGroup>
          }
        />
      </SettingsGroup>
      {set.error === null ? null : (
        <p role="alert" className="text-body-s text-error">
          {errorMessage(set.error)}
        </p>
      )}
    </div>
  );
}

function useFormat() {
  const { locale } = useLocale();
  const hours = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" });
  return {
    locale,
    hours: (seconds: number) => hours.format(seconds / 3_600),
    date: (ms: number | null | undefined) => (ms == null ? "" : day.format(new Date(ms))),
  };
}

/** The plan of this Mac's Cloud place, and what it may buy. */
export function CloudSection() {
  const format = useFormat();
  // The plan as it was when a Stripe page opened; null when nothing is awaited.
  // What the plan said when a Stripe page opened; null when nothing is awaited.
  const [waiting, setWaiting] = useState<string | null>(null);
  const quota = useQuery({
    ...orpc.compute.quota.queryOptions(),
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: waiting === null ? false : POLL_MS,
  });
  const open = useMutation(orpc.compute.openBilling.mutationOptions());
  const reference = useQuery(orpc.compute.get.queryOptions()).data?.beta.reference ?? null;
  // What a payment changes: the plan, the top-ups, the subscription; not the hours used.
  const paid =
    quota.data == null
      ? null
      : JSON.stringify([quota.data.plan, quota.data.extraSeconds, quota.data.subscription]);

  useEffect(() => {
    if (waiting !== null && paid !== waiting) setWaiting(null);
  }, [paid, waiting]);
  useEffect(() => {
    if (waiting === null) return;
    const deadline = setTimeout(() => setWaiting(null), WAIT_MS);
    return () => clearTimeout(deadline);
  }, [waiting]);

  if (quota.data == null) {
    return quota.isError ? (
      <p className="text-body-s text-error">{errorMessage(quota.error)}</p>
    ) : null;
  }
  const plan = quota.data;
  const ask = (page: ComputeBillingInput["page"]) =>
    open.mutate(
      { page, locale: format.locale === "fr" ? "fr" : "en" },
      {
        onSuccess: ({ outcome }) => {
          if (outcome === "opened") setWaiting(paid ?? "");
        },
      },
    );
  const outcome = open.data?.outcome;
  const problem =
    open.error !== null
      ? errorMessage(open.error)
      : outcome === undefined || outcome === "opened"
        ? null
        : billingText[outcome]();

  const subscription = plan.subscription ?? null;
  const paying = subscription !== null && subscription.status !== "ended";
  const offer = plan.plan === "trial" || plan.plan === "ended" || plan.plan === "beta";
  return (
    // Settings ▸ Abonnement (Téo, 2026-12-02): the plan, the offer worth taking,
    // the billing, the place's reference, each a part of its own.
    <div className="flex max-w-[40rem] flex-col gap-xl">
      <SettingsGroup title={m.cloud_plan_title()}>
        <div className="py-m">
          <PlanCard plan={plan} format={format} />
        </div>
      </SettingsGroup>
      {offer ? <FounderOffer onAsk={ask} pending={open.isPending} /> : null}
      {waiting === null ? null : (
        <div className="flex flex-wrap items-center gap-s">
          <p className="text-body-s text-cte-text-muted">{m.cloud_waiting()}</p>
          <Button variant="ghost" onClick={() => setWaiting(null)}>
            {m.cloud_waiting_stop()}
          </Button>
        </div>
      )}
      {problem === null ? null : (
        <p role="alert" className="text-body-s text-error">
          {problem}
        </p>
      )}
      {subscription === null ? null : (
        <SettingsGroup title={m.cloud_billing_title()}>
          {paying ? (
            <SettingsRow
              label={m.cloud_topup_row()}
              control={
                <Button
                  variant={isPeriodDone(plan) ? "primary" : "secondary"}
                  isPending={open.isPending}
                  onClick={() => ask("topup")}
                >
                  {m.cloud_topup()}
                </Button>
              }
            />
          ) : null}
          {/* Asked for at once by companies (Téo, 2026-12-02): on Stripe's page, every one. */}
          <SettingsRow
            label={m.cloud_invoices_row()}
            control={
              <Button variant="secondary" isPending={open.isPending} onClick={() => ask("portal")}>
                {m.cloud_invoices()}
              </Button>
            }
          />
          <SettingsRow
            label={m.cloud_manage_row()}
            description={m.cloud_stripe_note()}
            control={
              <Button
                variant={subscription.status === "past_due" ? "primary" : "secondary"}
                isPending={open.isPending}
                onClick={() => ask("portal")}
              >
                {subscription.status === "past_due" ? m.cloud_update_card() : m.cloud_manage()}
              </Button>
            }
          />
        </SettingsGroup>
      )}
      {reference === null ? null : <PlaceReference reference={reference} />}
    </div>
  );
}

/** The period's hours are spent, and no top-up is left. */
const isPeriodDone = (plan: ComputeQuota) =>
  (plan.limitSeconds ?? 0) > 0 &&
  plan.usedSeconds >= (plan.limitSeconds ?? 0) &&
  plan.extraSeconds <= 0;

/** The place's name for the operator (ADR 047): to give with a request, an erasure say. */
function PlaceReference({ reference }: { reference: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <SettingsGroup>
      <SettingsRow
        label={
          <>
            {m.cloud_reference()} <span className="font-data select-all">{reference}</span>
          </>
        }
        description={m.cloud_reference_detail()}
        control={
          <Button
            variant="ghost"
            onClick={() =>
              void navigator.clipboard.writeText(reference).then(() => setCopied(true))
            }
          >
            {copied ? m.cloud_reference_copied() : m.cloud_reference_copy()}
          </Button>
        }
      />
    </SettingsGroup>
  );
}

type Ask = (page: ComputeBillingInput["page"]) => void;

/** Where the plan stands: the trial's minutes, or the subscription's state and hours. */
function PlanCard({ plan, format }: { plan: ComputeQuota; format: ReturnType<typeof useFormat> }) {
  const subscription = plan.subscription ?? null;
  if (plan.period === "total" && plan.limitSeconds !== null) {
    const left = Math.max(0, Math.ceil((plan.limitSeconds - plan.usedSeconds) / 60));
    const total = Math.round(plan.limitSeconds / 60);
    return (
      <div className="flex flex-col gap-xs">
        <Meter
          value={Math.min(plan.usedSeconds, plan.limitSeconds)}
          max={plan.limitSeconds}
          high={plan.limitSeconds - 1}
          aria-label={m.cloud_trial()}
        >
          <MeterLabel>{m.cloud_trial()}</MeterLabel>
          <MeterValue>
            {() => m.cloud_trial_left({ left: String(left), total: String(total) })}
          </MeterValue>
        </Meter>
        {left === 0 ? <p className="text-body-s font-medium">{m.cloud_trial_done()}</p> : null}
      </div>
    );
  }
  const limit = plan.limitSeconds ?? 0;
  const status =
    subscription === null ? null : subscription.status === "ended" ? (
      <Badge>{m.cloud_ended()}</Badge>
    ) : subscription.status === "past_due" ? (
      <Badge variant="error">{m.cloud_past_due()}</Badge>
    ) : subscription.cancelAtPeriodEnd ? (
      <Badge variant="warning">{m.cloud_ends({ date: format.date(subscription.periodEnd) })}</Badge>
    ) : (
      <Badge variant="success">{m.cloud_active()}</Badge>
    );
  const paying = subscription !== null && subscription.status !== "ended";
  return (
    <div className="flex flex-col gap-s">
      {subscription === null ? null : (
        <div className="flex flex-wrap items-center gap-s">
          <span className="font-medium">{m.cloud_plan_founder()}</span>
          {status}
        </div>
      )}
      {subscription?.status === "active" && !subscription.cancelAtPeriodEnd ? (
        <p className="text-body-s text-cte-text-muted">
          {m.cloud_renews({ date: format.date(subscription.periodEnd) })}
        </p>
      ) : null}
      {subscription?.status === "active" && subscription.cancelAtPeriodEnd ? (
        <p className="text-body-s text-cte-text-muted">
          {m.cloud_ends_detail({ date: format.date(subscription.periodEnd) })}
        </p>
      ) : null}
      {subscription?.status === "past_due" ? (
        <p className="text-body-s text-cte-text-muted">{m.cloud_past_due_detail()}</p>
      ) : null}
      {subscription?.status === "ended" ? (
        <p className="text-body-s text-cte-text-muted">{m.cloud_ended_detail()}</p>
      ) : null}
      {limit > 0 ? (
        <Meter
          value={Math.min(plan.usedSeconds, limit)}
          max={limit}
          high={limit - 1}
          aria-label={m.cloud_period()}
        >
          <MeterLabel>{m.cloud_period()}</MeterLabel>
          <MeterValue>
            {() =>
              m.cloud_hours({ used: format.hours(plan.usedSeconds), limit: format.hours(limit) })
            }
          </MeterValue>
        </Meter>
      ) : null}
      {plan.extraSeconds > 0 ? (
        <p className="text-body-s text-cte-text-muted">
          {m.cloud_extra({ hours: format.hours(plan.extraSeconds) })}
        </p>
      ) : null}
      {isPeriodDone(plan) && subscription !== null && paying ? (
        <p className="text-body-s font-medium">
          {m.cloud_period_done({ date: format.date(subscription.periodEnd) })}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The plan a trial, an ended subscription or a beta place may take, as an
 * offer worth taking (Téo, 2026-12-02: « ça ne donne pas envie d'acheter »):
 * on the Cloud's sky, its price large, what it brings, one button.
 */
function FounderOffer({ onAsk, pending }: { onAsk: Ask; pending: boolean }) {
  const points = [m.cloud_offer_hours(), m.cloud_offer_kept(), m.cloud_offer_erased()];
  return (
    <section
      aria-labelledby="cloud-offer"
      className="sondine-cloud relative flex flex-col gap-m overflow-hidden corner-m p-l"
    >
      <SkySurface className="sondine-cloud-sky absolute inset-zero" />
      <div className="relative flex items-start justify-between gap-s">
        <h2 id="cloud-offer" className="font-display font-heavy text-body-xl">
          {m.cloud_founder()}
        </h2>
        <Badge>{m.cloud_offer_badge()}</Badge>
      </div>
      <p className="relative flex items-baseline gap-xs">
        <span className="font-display font-heavy text-display-s">{m.cloud_offer_price()}</span>
        <span className="text-body-s">{m.cloud_offer_per()}</span>
        {/* The usual price, plain to see (Téo, 2026-12-02). */}
        <span className="font-medium text-body-l line-through decoration-2">
          {m.cloud_offer_normal()}
        </span>
      </p>
      <ul className="relative flex flex-col gap-xs">
        {points.map((point) => (
          <li key={point} className="flex items-start gap-xs text-body-s">
            <CheckIcon aria-hidden className="mt-[calc((var(--line-s)-1em)/2)] shrink-0" />
            {point}
          </li>
        ))}
      </ul>
      <Button className="relative w-full" isPending={pending} onClick={() => onAsk("subscription")}>
        {m.cloud_subscribe()}
      </Button>
    </section>
  );
}

/**
 * How often the sidebar reads the Cloud's plan, while the Cloud transcribes:
 * every two minutes while the window is in sight (TanStack Query pauses the
 * interval when it is hidden), and on coming back to it, at most once a minute.
 * The hours used move as recordings go up.
 */
export const SIDEBAR_QUOTA_READS = {
  staleTime: 60_000,
  refetchInterval: 2 * 60_000,
  refetchIntervalInBackground: false,
  refetchOnWindowFocus: true,
} as const;

/**
 * The trial or the month's hours in the app's sidebar, while the Cloud
 * transcribes (Téo, 2026-12-02): how much is left at a glance; once it is
 * spent, the way to go on. Its plan is asked of the server only then, and
 * kept ten minutes.
 */
export function SidebarCloudCard() {
  const compute = useQuery(orpc.compute.get.queryOptions());
  const onCloud = compute.data?.destination === "beta" && compute.data.beta.joined;
  const quota = useQuery({
    ...orpc.compute.quota.queryOptions(),
    enabled: onCloud,
    retry: false,
    ...SIDEBAR_QUOTA_READS,
  });
  const plan = quota.data;
  if (!onCloud || plan == null) return null;
  const subscription = plan.subscription ?? null;
  const trial = plan.period === "total" && plan.limitSeconds !== null;
  const limit = plan.limitSeconds ?? 0;
  const spent =
    subscription?.status === "ended" ||
    (limit > 0 && plan.usedSeconds >= limit && plan.extraSeconds <= 0);
  if (limit === 0 && !spent) return null;
  const left = Math.max(0, Math.ceil((limit - plan.usedSeconds) / 60));
  if (spent) {
    // Spent: a card as the ongoing conversation's, on the site's plum sky, its way on (Téo,
    // 2026-12-02: « se rapprocher de ce bouton, juste changer la couleur »). Its sky
    // runs only in this state.
    return (
      <section
        aria-label={m.settings_subscription_title()}
        className="sondine-sky-ink relative mb-m overflow-hidden corner-m shadow-s ring-[1px] ring-neutral-4-transparent"
      >
        <SkySurface colors={SKY_PLUM} className="absolute inset-zero" />
        <Link
          to="/settings/$page"
          params={{ page: "subscription" }}
          className="relative flex min-h-[4.5rem] flex-col justify-center gap-xxs corner-m p-s pe-[calc(var(--space-xxl)+var(--space-xs))] focus-ring"
        >
          <span className="font-medium text-body-s">
            {trial ? m.cloud_sidebar_trial_done() : m.cloud_sidebar_limit()}
          </span>
          <span className="text-body-xs opacity-80">
            {trial || subscription?.status === "ended" ? m.cloud_sidebar_go_on() : m.cloud_topup()}
          </span>
        </Link>
        <span
          aria-hidden
          className="sky-glass pointer-events-none absolute end-s top-1/2 flex -translate-y-1/2 corner-s p-xs [&_svg]:size-(--line-s)"
        >
          <ArrowRightIcon />
        </span>
      </section>
    );
  }
  return (
    // Part of the sidebar, no card of its own, apart from « Réglages » (Téo, 2026-12-02).
    <section
      aria-label={m.settings_subscription_title()}
      className="flex flex-col gap-xs px-xs pb-m"
    >
      <div className="flex items-baseline justify-between gap-xs text-body-s">
        <span className="font-medium">{trial ? m.cloud_trial() : m.cloud_period()}</span>
        <span className="text-cte-text-muted tabular-nums">
          {trial
            ? m.cloud_sidebar_minutes({ left: String(left) })
            : m.cloud_sidebar_hours({
                used: String(Math.round(plan.usedSeconds / 3_600)),
                limit: String(Math.round(limit / 3_600)),
              })}
        </span>
      </div>
      {/* The Cloud's colors, moving, in place of a black bar (styles.css, `.cloud-bar`). */}
      <div
        role="meter"
        aria-label={trial ? m.cloud_trial() : m.cloud_period()}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={Math.min(plan.usedSeconds, limit)}
        className="h-s overflow-hidden rounded-[calc(var(--radius-xs)/2)] bg-neutral-3"
      >
        {/* The Founder card's colors, all of them within the hours used, so they show
            even on a short bar (Téo, 2026-12-02). */}
        <div
          className="cloud-bar h-full rounded-[calc(var(--radius-xs)/2)]"
          style={{ width: `${Math.max(2, Math.min(100, (plan.usedSeconds / limit) * 100))}%` }}
        />
      </div>
    </section>
  );
}
