import type { ComputeDestination } from "@sondine/api";
import { Button } from "@sondine/ui/components/button";
import { Notice } from "@sondine/ui/components/notice";
import { ChevronLeftIcon, ChevronRightIcon } from "@sondine/ui/icon";
import { useState, type ReactNode } from "react";
import { CLOUD_WAITLIST_URL } from "../../../shared/cloud";
import { WhereHint } from "./settings-hints";
import { m } from "../../paraglide/messages.js";
import { ModelPanel, useModels } from "../models/model-panel";
import { modelsBusy, modelsReady } from "../models/model-view";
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
  if (step === "model" && status?.destination === "device") {
    return (
      <StepFrame title={m.compute_device()} onBack={back}>
        <p className="text-cte-text-muted">{m.welcome_model_intro()}</p>
        <div className="w-full">
          <ModelPanel compact />
        </div>
      </StepFrame>
    );
  }
  return (
    <>
      {part(m.compute_title(), <ComputeSection onOpen={setStep} />, <WhereHint />)}
      {status?.destination === "device" ? <ModelStepRow onOpen={() => setStep("model")} /> : null}
    </>
  );
}

/** A step: the way back to the choice, its title, its content. */
function StepFrame({
  title,
  onBack,
  children,
}: {
  title: string;
  onBack: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex max-w-[40rem] flex-col items-start gap-m">
      <Button variant="ghost" className="-ms-s" onClick={onBack}>
        <ChevronLeftIcon />
        {m.compute_title()}
      </Button>
      <h2 className="font-display font-medium text-display-xxs">{title}</h2>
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
    <StepFrame title={m.compute_own_confirm_title()} onBack={leave}>
      <ConsentPoints
        points={[m.own_point_sent(), m.own_point_access(), m.own_point_back()]}
        details={<p>{m.compute_own_confirm()}</p>}
      />
      {connected ? null : (
        <div className="w-full">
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
    <StepFrame title={m.compute_beta_title()} onBack={leave}>
      {joined ? null : <WaveGauge />}
      <ConsentPoints
        points={[m.cloud_point_sent(), m.cloud_point_access(), m.cloud_point_price()]}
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
      />
      {joined ? null : <BetaInviteField value={invite} onChange={setInvite} />}
      {join.problem === null ? null : <Notice className="w-full">{join.problem}</Notice>}
      <StepActions>
        <Button variant="ghost" onClick={leave}>
          {m.compute_beta_later()}
        </Button>
        <Button
          isPending={join.pending}
          disabled={!joined && invite.trim() === "" && full}
          onClick={() => join.take(finish, invite)}
        >
          {joined || invite.trim() !== "" ? m.compute_beta_use() : m.compute_trial_start()}
        </Button>
      </StepActions>
    </StepFrame>
  );
}

/** This Mac's model in one line, ready or to get, opening its step. */
function ModelStepRow({ onOpen }: { onOpen: () => void }) {
  const models = useModels();
  const state =
    models.data === undefined
      ? null
      : modelsReady(models.data)
        ? m.settings_model_ready()
        : modelsBusy(models.data)
          ? m.settings_model_busy()
          : m.settings_model_missing();
  return (
    <button
      type="button"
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
