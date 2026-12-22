import type { ComputeDestination, DeviceMode, ModelsStatus } from "@sondine/api";
import { Button } from "@sondine/ui/components/button";
import { Notice } from "@sondine/ui/components/notice";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "@sondine/ui/components/dialog";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  InfoIcon,
  SparkleIcon,
} from "@sondine/ui/icon";
import { useState, type ReactNode } from "react";
import { CLOUD_WAITLIST_URL, COMPUTE_GUIDE_URL } from "../../../shared/cloud";
import { WhereHint } from "./settings-hints";
import { m } from "../../paraglide/messages.js";
import { ModelPanel, useModels } from "../models/model-panel";
import { EngineDownload } from "../models/engine-download";
import { UnusedEngine } from "../models/unused-engine";
import {
  downloadLeft,
  efficientModels,
  engineDownloadView,
  modelsBusy,
  modelsReady,
} from "../models/model-view";
import { useLocale } from "../../i18n/locale";
import { formatBytes } from "../../lib/bytes";
import { ConsentPoints } from "../shell/consent-points";
import { useWaveFull, WaveGauge } from "./cloud-section";
import {
  BetaInviteField,
  ComputeSection,
  OwnLinkForm,
  useChoose,
  useCompute,
  useConnectOwn,
  useJoinBeta,
} from "./compute-section";
import { deviceIntro, deviceTitle } from "./device-engine";

// Settings › Transcription in the first run's steps (Téo, 2026-12-01;
// welcome/transcription-step.tsx): where to transcribe, then a step of its
// own for what the choice asks: this Mac's model, your machine's link, or the
// Cloud's terms. No dialog: a click on a place leads to its step, whose way
// out is on the left and whose action is on the right.

type Step = "where" | "model" | "own" | "beta";

export function TranscriptionSettings({
  part,
}: {
  part: (title: string, body: ReactNode, hint?: ReactNode) => ReactNode;
}) {
  const [step, setStep] = useState<Step>("where");
  const compute = useCompute();
  const status = compute.data;
  const back = () => setStep("where");
  if (status !== undefined && step === "own") {
    return <OwnStep current={status.destination} connected={status.own !== null} onDone={back} />;
  }
  if (status !== undefined && step === "beta") {
    return <BetaStep current={status.destination} joined={status.beta.joined} onDone={back} />;
  }
  const engine = status?.deviceMode ?? "nemotron";
  if (step === "model" && status?.destination === "device") {
    return (
      <StepFrame title={deviceTitle(engine)} onBack={back}>
        <p className="text-cte-text-muted">{deviceIntro(engine)}</p>
        <div className="w-full">
          <EnginePanel engine={engine} />
        </div>
      </StepFrame>
    );
  }
  return (
    <>
      {part(m.compute_title(), <ComputeSection onOpen={setStep} />, <WhereHint />)}
      {status?.destination === "device" ? (
        <ModelStepRow engine={engine} onOpen={() => setStep("model")} />
      ) : null}
      {/* The multilingual engine's 19 GB, while another one transcribes (ADR 067). */}
      {status === undefined ? null : <UnusedEngine compute={status} />}
    </>
  );
}

/**
 * A step: the way back to the choice, its title and, at the right of its line,
 * « Détails »: the whole text as it was, in a window (Téo, 2026-12-02: not
 * unfolded in the page), then its content.
 */
function StepFrame({
  title,
  onBack,
  details,
  children,
}: {
  title: string;
  onBack: () => void;
  details?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex max-w-[40rem] flex-col items-start gap-m">
      {/* Its ghost inset within the page's margin, so its fill is never cut (Téo, 2026-12-02). */}
      <Button variant="ghost" className="-ms-xs" onClick={onBack}>
        <ChevronLeftIcon />
        {m.compute_title()}
      </Button>
      <div className="flex w-full items-center justify-between gap-s">
        <h2 className="font-display font-medium text-display-xxs">{title}</h2>
        {details === undefined ? null : (
          <Dialog>
            <DialogTrigger render={<Button variant="ghost" className="text-cte-text-muted" />}>
              <InfoIcon />
              {m.consent_details()}
            </DialogTrigger>
            <DialogPopup className="w-[min(32rem,calc(100vw-var(--space-xl)))]">
              <DialogTitle>{title}</DialogTitle>
              <div className="flex flex-col gap-xs text-body-s text-cte-text-muted">{details}</div>
              <DialogClose variant="primary" className="w-full">
                {m.hint_done()}
              </DialogClose>
            </DialogPopup>
          </Dialog>
        )}
      </div>
      {children}
    </div>
  );
}

/** The step's buttons on one row: the way out on the left, the action on the right. */
function StepActions({ children }: { children: ReactNode }) {
  return <div className="flex w-full items-center justify-between gap-xs pt-xs">{children}</div>;
}

/** Your machine: what leaves, then its link, unless it is connected already. */
function OwnStep({
  current,
  connected,
  onDone,
}: {
  current: ComputeDestination;
  connected: boolean;
  onDone: () => void;
}) {
  const connect = useConnectOwn(current);
  const choose = useChoose();
  const leave = () => {
    connect.leave();
    onDone();
  };
  const finish = () => {
    connect.finish();
    onDone();
  };
  return (
    <StepFrame
      title={m.compute_own_confirm_title()}
      onBack={leave}
      details={<p>{m.compute_own_confirm()}</p>}
    >
      <ConsentPoints points={[m.own_point_sent(), m.own_point_access(), m.own_point_back()]} />
      {connected ? null : (
        <div className="flex w-full flex-col gap-l">
          {/* The machine is set up by its guide, or by an agent there (Téo, 2026-12-02);
              then, apart, the line it printed. */}
          <div className="flex flex-wrap items-center gap-xs">
            <Button
              variant="secondary"
              nativeButton={false}
              render={<a href={COMPUTE_GUIDE_URL} target="_blank" rel="noreferrer" />}
            >
              {m.welcome_own_guide()}
              <ExternalLinkIcon />
            </Button>
            <CopyPrompt />
          </div>
          <OwnLinkForm id="compute-connect" connect={connect} onConnected={finish} />
        </div>
      )}
      {connect.problem === null ? null : <Notice className="w-full">{connect.problem}</Notice>}
      <StepActions>
        <Button variant="ghost" onClick={leave}>
          {m.cancel()}
        </Button>
        {connected ? (
          <Button
            isPending={choose.isPending}
            onClick={() => choose.mutate({ destination: "own" }, { onSuccess: finish })}
          >
            {m.compute_own_use()}
          </Button>
        ) : (
          <Button
            type="submit"
            form="compute-connect"
            disabled={connect.link.trim() === ""}
            isPending={connect.pending}
          >
            {m.compute_connect()}
          </Button>
        )}
      </StepActions>
    </StepFrame>
  );
}

/** The Cloud: the wave, the essentials, the whole terms behind « Détails », one click. */
function BetaStep({
  current,
  joined,
  onDone,
}: {
  current: ComputeDestination;
  joined: boolean;
  onDone: () => void;
}) {
  const join = useJoinBeta(current);
  const [invite, setInvite] = useState("");
  // As in the first run: the invite beside the trial's button, its field in a window.
  const [inviting, setInviting] = useState(false);
  const full = useWaveFull(!joined);
  const leave = () => {
    join.leave();
    onDone();
  };
  const finish = () => {
    join.finish();
    onDone();
  };
  return (
    <StepFrame
      title={m.compute_beta_title()}
      onBack={leave}
      details={
        <>
          <p>{m.compute_beta_what()}</p>
          <p>{m.compute_beta_honour()}</p>
          <p>{m.compute_beta_others()}</p>
          {joined ? null : <p>{m.compute_trial_terms()}</p>}
          <p>
            {m.compute_beta_secure()}{" "}
            <a className="underline" href={CLOUD_WAITLIST_URL} target="_blank" rel="noreferrer">
              {m.compute_beta_write()}
            </a>
          </p>
        </>
      }
    >
      {joined ? null : <WaveGauge />}
      <ConsentPoints
        points={[m.cloud_point_sent(), m.cloud_point_access(), m.cloud_point_price()]}
      />
      <Dialog open={inviting} onOpenChange={(open) => open || setInviting(false)}>
        <DialogPopup className="w-[min(28rem,calc(100vw-var(--space-xl)))]">
          <DialogTitle>{m.compute_beta_invite_open()}</DialogTitle>
          <BetaInviteField value={invite} onChange={setInvite} opened />
          {join.problem === null ? null : <Notice>{join.problem}</Notice>}
          <DialogFooter>
            <DialogClose>{m.usage_close()}</DialogClose>
            <Button
              isPending={join.pending}
              disabled={invite.trim() === ""}
              onClick={() => join.take(finish, invite)}
            >
              {m.compute_beta_use()}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      {join.problem === null || inviting ? null : (
        <Notice className="w-full">{join.problem}</Notice>
      )}
      <StepActions>
        <Button variant="ghost" onClick={leave}>
          {m.compute_beta_later()}
        </Button>
        <span className="flex items-center gap-xs">
          {joined ? null : (
            <Button variant="secondary" onClick={() => setInviting(true)}>
              {m.compute_beta_invite_open()}
            </Button>
          )}
          <Button
            isPending={join.pending && !inviting}
            disabled={!joined && full}
            onClick={() => join.take(finish, "")}
          >
            {joined ? m.compute_beta_use() : m.compute_trial_start()}
          </Button>
        </span>
      </StepActions>
    </StepFrame>
  );
}

/** Nemotron's model, or the efficient engine as one download (ADR 067). */
function EnginePanel({ engine }: { engine: DeviceMode }) {
  return engine === "nemotron" ? (
    <ModelPanel compact />
  ) : (
    <EngineDownload title={deviceTitle(engine)} />
  );
}

/**
 * This Mac's model in one line, ready or to get, opening its step; what is
 * left to download, from the Mac's memory for DiCoW (ADR 067).
 */
function ModelStepRow({ engine, onOpen }: { engine: DeviceMode; onOpen: () => void }) {
  const models = useModels();
  const { locale } = useLocale();
  const status = models.data;
  const state = status === undefined ? null : modelState(status, engine, locale);
  return (
    <button
      type="button"
      data-setting="model"
      onClick={onOpen}
      className="flex max-w-[40rem] items-center gap-s corner-m bg-neutral-2 p-m text-start focus-ring transition-[background-color] duration-motion ease-motion control-hover:bg-neutral-3 motion-reduce:transition-none"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-xxs">
        <span className="font-medium">{m.settings_model()}</span>
        {state === null ? null : <span className="text-body-s text-cte-text-muted">{state}</span>}
      </span>
      <ChevronRightIcon className="text-cte-text-muted" />
    </button>
  );
}

function modelState(status: ModelsStatus, engine: DeviceMode, locale: string): string {
  if (engine === "nemotron") {
    if (modelsReady(status)) return m.settings_model_ready();
    if (modelsBusy(status)) return m.settings_model_busy();
    return m.compute_device_download({ size: formatBytes(downloadLeft(status), locale) });
  }
  const view = engineDownloadView(status, efficientModels(status), status.dicowOptional);
  if (view.ready) return m.settings_model_ready();
  if (view.busy) return m.settings_model_busy();
  return m.compute_device_download({ size: formatBytes(view.leftBytes, locale) });
}

/**
 * A prompt to paste into an agent on the machine (Téo, 2026-12-02): it sets
 * the server up as its guide says, adds this Mac, and gives back the line to
 * paste here. Copied, never sent.
 */
function CopyPrompt() {
  const [copied, setCopied] = useState(false);
  return (
    // As the guide's button, with an agent's mark (Téo, 2026-12-02).
    <Button
      variant="secondary"
      onClick={() =>
        void navigator.clipboard
          .writeText(m.compute_own_agent_prompt({ url: COMPUTE_GUIDE_URL }))
          .then(() => setCopied(true))
      }
    >
      {copied ? <CheckIcon /> : <SparkleIcon />}
      {copied ? m.compute_own_prompt_copied() : m.compute_own_prompt()}
    </Button>
  );
}
