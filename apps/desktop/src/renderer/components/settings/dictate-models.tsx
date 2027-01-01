import type { DictationStatus, ModelArtifactStatus } from "@sondine/api";
import { cn } from "@sondine/ui";
import { Button } from "@sondine/ui/components/button";
import { Dialog, DialogCornerClose, DialogPopup, DialogTitle } from "@sondine/ui/components/dialog";
import { ArrowLeftIcon, ChevronRightIcon, DownloadIcon } from "@sondine/ui/icon";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { formatBytes } from "../../lib/bytes";
import { getLocale } from "../../paraglide/runtime.js";
import { m } from "../../paraglide/messages.js";
import { useModels } from "../models/model-panel";
import { standIn } from "../models/model-view";

// The dictation's model (ADR 056), as Hex chooses it: for the language the
// user speaks, the models that speak it side by side, the recommended one
// marked; then every model, with « Ajouter un fichier… » for one already on
// the Mac. A model is taken from Hex's folder by a clone, downloaded from its
// pinned URL, or added from a file; each is checked by its sha256.

type Model = DictationStatus["models"][number];

/**
 * A language's name in the window's language: « Français » in a list,
 * « français » in a sentence (`inSentence`).
 */
export function languageName(tag: string, inSentence = false): string {
  try {
    const name = new Intl.DisplayNames([getLocale()], { type: "language" }).of(tag);
    if (name === undefined) return tag;
    return inSentence ? name : name.charAt(0).toUpperCase() + name.slice(1);
  } catch {
    return tag;
  }
}

/** Every language a dictation model takes, by name; one the window cannot name is left out. */
export function dictationLanguages(models: readonly Model[]): string[] {
  const tags = new Set(
    models.flatMap((model) => model.languages).filter((tag) => languageName(tag, true) !== tag),
  );
  return [...tags].sort((a, b) => languageName(a).localeCompare(languageName(b), getLocale()));
}

/**
 * Whether `model` takes `language`. « Automatique » suits every model: one
 * that cannot find the language is told it, read from Parakeet's words.
 */
export function speaks(model: Model, language: string): boolean {
  return language === "auto" || model.languages.includes(language);
}

function highlight(model: Model): string {
  return {
    "hears-language": () =>
      m.settings_dictate_model_hears_language({ count: model.languages.length }),
    "fewest-errors": () =>
      m.settings_dictate_model_fewest_errors({ count: model.languages.length }),
    "writes-while-speaking": () =>
      m.settings_dictate_model_writes_while_speaking({ count: model.languages.length }),
    "most-languages": () => m.settings_dictate_model_most_languages(),
    lightest: () => m.settings_dictate_model_lightest({ count: model.languages.length }),
  }[model.highlight]();
}

function waitLabel(model: Model): string {
  if (model.waitMs < 100) return m.settings_dictate_model_wait_none();
  if (model.waitMs < 1_000) return m.settings_dictate_model_wait_under_second();
  return m.settings_dictate_model_wait_seconds({ seconds: Math.round(model.waitMs / 1_000) });
}

export function ModelChooser({
  status,
  onUse,
}: {
  status: DictationStatus;
  onUse: (artifactId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const models = useModels();
  const artifacts = models.data?.artifacts ?? [];
  const artifactOf = (model: Model) =>
    artifacts.find((artifact) => artifact.artifactId === model.artifactId);
  /** The model it replaces, which writes until it is downloaded (Parakeet v3 for Ultra). */
  const standInOf = (model: Model) => {
    const artifact = artifactOf(model);
    return models.data === undefined || artifact === undefined
      ? null
      : standIn(models.data, artifact);
  };
  const language = status.settings.language;
  const current = status.models.find((model) => model.artifactId === status.settings.model);
  const fitting = status.models.filter((model) => speaks(model, language));
  const others = status.models.filter((model) => !speaks(model, language));
  // The default model leads when it speaks the language; else the quickest.
  const recommended =
    fitting.find((model) => model.artifactId === status.models[0]?.artifactId) ??
    [...fitting].sort((a, b) => a.waitMs - b.waitMs)[0];
  const compared = fitting.slice(0, 3);
  const title =
    language === "auto"
      ? m.settings_dictate_model_title()
      : m.settings_dictate_model_title_for({ language: languageName(language, true) });
  const action = (model: Model) => (
    <ModelAction
      model={model}
      artifact={artifactOf(model)}
      previous={standInOf(model)}
      used={model.artifactId === status.settings.model}
      onUse={() => onUse(model.artifactId)}
    />
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setAll(false);
      }}
    >
      <Button variant="ghost" onClick={() => setOpen(true)}>
        {/* The model that writes: v3 until Ultra is downloaded. */}
        {current === undefined
          ? status.settings.model
          : ((standInOf(current) ?? artifactOf(current))?.displayName ?? current.artifactId)}
        <ChevronRightIcon />
      </Button>
      <DialogPopup className="w-[min(48rem,calc(100vw-var(--space-xl)))]">
        <DialogCornerClose aria-label={m.settings_dictate_close()} />
        {all ? (
          <AllModels
            fitting={fitting}
            others={others}
            recommended={recommended?.artifactId}
            artifactOf={artifactOf}
            action={action}
            onBack={() => setAll(false)}
            addable={status.models.map((model) => model.artifactId)}
          />
        ) : (
          <>
            <DialogTitle>{title}</DialogTitle>
            <table className="w-full table-fixed border-separate border-spacing-x-s text-body-s">
              <thead>
                <tr>
                  <th className="w-[9rem]" />
                  {compared.map((model) => (
                    <th key={model.artifactId} className="pb-s text-start align-top font-normal">
                      <span className="block text-body-xs text-cte-accent">
                        {model.artifactId === recommended?.artifactId
                          ? m.settings_dictate_model_recommended()
                          : " "}
                      </span>
                      <span className="block font-medium text-body">
                        {artifactOf(model)?.displayName ?? model.artifactId}
                      </span>
                      <span className="block text-cte-text-muted">{highlight(model)}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <CompareRow label={m.settings_dictate_model_wait()}>
                  {compared.map((model) => (
                    <td key={model.artifactId}>{waitLabel(model)}</td>
                  ))}
                </CompareRow>
                <CompareRow label={m.settings_dictate_model_languages()}>
                  {compared.map((model) => (
                    <td key={model.artifactId}>{model.languages.length}</td>
                  ))}
                </CompareRow>
                <CompareRow label={m.settings_dictate_model_size()}>
                  {compared.map((model) => (
                    <td key={model.artifactId}>
                      {formatBytes(artifactOf(model)?.sizeBytes ?? 0, getLocale())}
                    </td>
                  ))}
                </CompareRow>
                <tr>
                  <td />
                  {compared.map((model) => (
                    <td key={model.artifactId} className="pt-s">
                      {action(model)}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
            <Button variant="ghost" className="justify-between" onClick={() => setAll(true)}>
              {m.settings_dictate_model_more()}
              <ChevronRightIcon />
            </Button>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function CompareRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <tr className="[&>td]:border-t [&>td]:border-cte-border [&>td]:py-xs">
      <td className="text-cte-text-muted">{label}</td>
      {children}
    </tr>
  );
}

function AllModels({
  fitting,
  others,
  recommended,
  artifactOf,
  action,
  onBack,
  addable,
}: {
  fitting: readonly Model[];
  others: readonly Model[];
  recommended: string | undefined;
  artifactOf: (model: Model) => ModelArtifactStatus | undefined;
  action: (model: Model) => React.ReactNode;
  onBack: () => void;
  addable: readonly string[];
}) {
  const add = useMutation(orpc.models.addFile.mutationOptions());
  const [showOthers, setShowOthers] = useState(false);
  const row = (model: Model) => {
    const artifact = artifactOf(model);
    return (
      <li
        key={model.artifactId}
        className="flex items-center gap-m border-t border-cte-border py-s"
      >
        <span className="flex min-w-0 flex-1 flex-col text-body-s">
          <span className="flex items-baseline gap-xs">
            <span className="font-medium text-body">
              {artifact?.displayName ?? model.artifactId}
            </span>
            {model.artifactId === recommended ? (
              <span className="text-body-xs text-cte-accent">
                {m.settings_dictate_model_recommended()}
              </span>
            ) : null}
          </span>
          <span>{highlight(model)}</span>
          <span className="text-cte-text-muted">
            {[
              waitLabel(model),
              m.settings_dictate_model_languages_count({ count: model.languages.length }),
              formatBytes(artifact?.sizeBytes ?? 0, getLocale()),
            ].join(" · ")}
          </span>
          {artifact === undefined ? null : (
            <a
              href={artifact.license.url}
              target="_blank"
              rel="noreferrer"
              className="text-cte-text-muted underline underline-offset-2"
            >
              {m.settings_dictate_model_license({ name: artifact.license.name })}
            </a>
          )}
        </span>
        {action(model)}
      </li>
    );
  };
  const outcome = add.data?.outcome;
  return (
    <>
      <div className="flex items-center gap-s pe-xl">
        <Button
          variant="ghost"
          size="icon-s"
          aria-label={m.settings_dictate_back()}
          onClick={onBack}
        >
          <ArrowLeftIcon />
        </Button>
        <DialogTitle className="flex-1">{m.settings_dictate_model_all()}</DialogTitle>
        <Button
          variant="secondary"
          isPending={add.isPending}
          onClick={() => add.mutate({ artifactIds: [...addable] })}
        >
          {m.settings_dictate_model_add_file()}
        </Button>
      </div>
      {add.error !== null || outcome === "unknown-file" ? (
        <p role="alert" className="text-body-s text-error">
          {add.error === null ? m.settings_dictate_model_unknown_file() : errorMessage(add.error)}
        </p>
      ) : null}
      <ul className="flex max-h-[60vh] flex-col overflow-y-auto">
        {fitting.map(row)}
        {others.length === 0 ? null : showOthers ? (
          others.map(row)
        ) : (
          <li className="border-t border-cte-border pt-s">
            <Button
              variant="ghost"
              className="w-full justify-between"
              onClick={() => setShowOthers(true)}
            >
              {m.settings_dictate_model_others()}
              <ChevronRightIcon />
            </Button>
          </li>
        )}
      </ul>
    </>
  );
}

/**
 * In use, Use, or how to get it: from Hex's folder (a clone), another file
 * found on the Mac, or a download; its progress while it goes. A model that
 * replaces one still installed says so under its download (`previous`).
 */
function ModelAction({
  model,
  artifact,
  previous,
  used,
  onUse,
}: {
  model: Model;
  artifact: ModelArtifactStatus | undefined;
  previous: ModelArtifactStatus | null;
  used: boolean;
  onUse: () => void;
}) {
  const input = { artifactId: model.artifactId };
  const importFound = useMutation(orpc.models.import.mutationOptions());
  const download = useMutation(orpc.models.download.mutationOptions());
  const cancel = useMutation(orpc.models.cancel.mutationOptions());
  const error = importFound.error ?? download.error ?? cancel.error;
  if (artifact === undefined) return null;
  // Kept under its download, before and during, as on the live text card.
  const replaces =
    previous === null ? null : (
      <span className="max-w-[14rem] text-body-xs text-cte-text-muted">
        {m.model_replaces({
          name: previous.displayName,
          size: formatBytes(previous.sizeBytes, getLocale()),
        })}
      </span>
    );
  if (!model.available) {
    return (
      <span className="text-body-s text-cte-text-muted">
        {m.settings_dictate_model_unavailable()}
      </span>
    );
  }
  if (artifact.phase === "ready") {
    return used ? (
      <span className="flex items-center gap-xs text-body-s">
        <span aria-hidden className="size-xs rounded-full bg-cte-accent" />
        {m.settings_dictate_model_used()}
      </span>
    ) : (
      <Button variant="secondary" onClick={onUse}>
        {m.settings_dictate_model_use()}
      </Button>
    );
  }
  if (
    artifact.phase === "importing" ||
    artifact.phase === "downloading" ||
    artifact.phase === "verifying"
  ) {
    return (
      <span className="flex flex-col items-start gap-xxs">
        <span className="flex items-center gap-s text-body-s text-cte-text-muted">
          {artifact.progress === null ? "…" : `${Math.round(artifact.progress * 100)} %`}
          {artifact.phase === "downloading" ? (
            <Button variant="ghost" onClick={() => cancel.mutate({ ...input, discard: false })}>
              {m.settings_dictate_model_cancel()}
            </Button>
          ) : null}
        </span>
        {replaces}
      </span>
    );
  }
  const fromHex = artifact.found?.path.includes("/hex/models/") === true;
  return (
    <span className="flex flex-col items-start gap-xxs">
      {artifact.found === null ? (
        <Button
          variant="ghost"
          isPending={download.isPending}
          aria-label={m.settings_dictate_model_download_named({ name: artifact.displayName })}
          onClick={() => download.mutate(input)}
        >
          <DownloadIcon />
          {formatBytes(artifact.sizeBytes, getLocale())}
        </Button>
      ) : (
        <Button
          variant="secondary"
          isPending={importFound.isPending}
          onClick={() => importFound.mutate(input)}
        >
          {fromHex ? m.settings_dictate_model_from_hex() : m.settings_dictate_model_import()}
        </Button>
      )}
      {replaces}
      {error === null && artifact.problem === null ? null : (
        <span role="alert" className={cn("text-body-xs text-error")}>
          {error === null ? artifact.problem?.message : errorMessage(error)}
        </span>
      )}
    </span>
  );
}
