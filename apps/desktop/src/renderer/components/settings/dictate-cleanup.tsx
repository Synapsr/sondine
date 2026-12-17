import type { DictationSettings, DictationStatus, ModelArtifactStatus } from "@sondine/api";
import { Button } from "@sondine/ui/components/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@sondine/ui/components/select";
import { ToggleGroup, ToggleGroupItem } from "@sondine/ui/components/toggle-group";
import { DownloadIcon } from "@sondine/ui/icon";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { errorMessage, orpc } from "../../core/orpc";
import { formatBytes } from "../../lib/bytes";
import { m } from "../../paraglide/messages.js";
import { getLocale } from "../../paraglide/runtime.js";
import { useModels } from "../models/model-panel";
import { ChatConfirmDialog } from "./chat-section";
import { InfoLabel, SettingsRow } from "./settings-rows";

// The cleanup before the paste (ADR 064), two rows under « Résultat »:
// « Nettoyer » (Non, Léger, Réécrit) and, once on, « Avec » (Ce Mac, or the
// user's Claude). What each level does is behind the ⓘ; what is missing to
// clean (the Mac's model, Claude's yes) says itself under « Avec ».

type Level = DictationSettings["cleanup"];
type Engine = DictationSettings["cleanupWith"];

export function CleanupRows({
  status,
  save,
}: {
  status: DictationStatus;
  save: (patch: Partial<DictationSettings>) => void;
}) {
  const { cleanup } = status.settings;
  const levels: readonly { readonly value: Level; readonly label: string }[] = [
    { value: "off", label: m.settings_dictate_cleanup_off() },
    { value: "light", label: m.settings_dictate_cleanup_light() },
    { value: "rewrite", label: m.settings_dictate_cleanup_rewrite() },
  ];
  return (
    <>
      <SettingsRow
        anchor="dictate-cleanup"
        label={
          <InfoLabel info={m.settings_dictate_cleanup_info()}>
            {m.settings_dictate_cleanup()}
          </InfoLabel>
        }
        control={
          <ToggleGroup<Level>
            aria-label={m.settings_dictate_cleanup()}
            value={[cleanup]}
            onValueChange={([next]) => {
              if (next === undefined || next === cleanup) return;
              // Rewritten only with Claude: chosen on this Mac, Claude is asked for.
              save(
                next === "rewrite" ? { cleanup: next, cleanupWith: "claude" } : { cleanup: next },
              );
            }}
          >
            {levels.map((level) => (
              <ToggleGroupItem<Level> key={level.value} value={level.value}>
                {level.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        }
      />
      {cleanup === "off" ? null : <EngineRow status={status} save={save} />}
    </>
  );
}

function EngineRow({
  status,
  save,
}: {
  status: DictationStatus;
  save: (patch: Partial<DictationSettings>) => void;
}) {
  const { cleanup, cleanupWith } = status.settings;
  const [confirming, setConfirming] = useState(false);
  const models = useModels();
  const artifact = models.data?.artifacts.find(
    (candidate) => candidate.artifactId === status.cleanup.macModel,
  );
  const engines: readonly { readonly value: Engine; readonly label: string }[] = [
    { value: "mac", label: m.settings_dictate_cleanup_mac() },
    { value: "claude", label: "Claude" },
  ];
  return (
    <>
      <SettingsRow
        anchor="dictate-cleanup-with"
        label={m.settings_dictate_cleanup_with()}
        description={
          cleanupWith === "claude" ? (
            status.cleanup.claude === "ready" ? (
              m.settings_dictate_cleanup_claude_leaves()
            ) : (
              <span className="flex items-center gap-s">
                {m.settings_dictate_cleanup_claude_leaves()}
                <Button variant="secondary" onClick={() => setConfirming(true)}>
                  {m.settings_dictate_cleanup_claude_allow()}
                </Button>
              </span>
            )
          ) : status.cleanup.mac === "ready" && status.cleanup.macTooSlow ? (
            // Its last cleanups all came past their deadline: pasted raw (ADR 064).
            <span className="flex flex-col items-start gap-xs">
              <span className="text-error">{m.settings_dictate_cleanup_mac_slow()}</span>
              <span className="flex items-center gap-s">
                <Button variant="secondary" onClick={() => save({ cleanupWith: "claude" })}>
                  {m.settings_dictate_cleanup_use_claude()}
                </Button>
                <Button variant="ghost" onClick={() => save({ cleanup: "off" })}>
                  {m.settings_dictate_cleanup_turn_off()}
                </Button>
              </span>
            </span>
          ) : status.cleanup.mac === "memory" ? (
            <span className="text-error">{m.settings_dictate_cleanup_mac_memory()}</span>
          ) : status.cleanup.mac === "unavailable" ? (
            <span className="text-error">{m.settings_dictate_model_unavailable()}</span>
          ) : status.cleanup.mac === "missing" ? (
            <ModelDownload artifact={artifact} />
          ) : undefined
        }
        control={
          <Select
            items={engines}
            value={cleanupWith}
            onValueChange={(next) => {
              const found = engines.find((engine) => engine.value === next);
              if (found === undefined || found.value === cleanupWith) return;
              // The rewritten level is Claude's alone: on this Mac, the light one.
              save(
                found.value === "mac" && cleanup === "rewrite"
                  ? { cleanupWith: "mac", cleanup: "light" }
                  : { cleanupWith: found.value },
              );
            }}
          >
            <SelectTrigger aria-label={m.settings_dictate_cleanup_with()}>
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {engines.map((engine) => (
                <SelectItem key={engine.value} value={engine.value}>
                  {engine.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <ChatConfirmDialog open={confirming} onOpenChange={setConfirming} />
    </>
  );
}

/** The Mac's model to get: imported when it is on the Mac already, else downloaded; its progress. */
function ModelDownload({ artifact }: { artifact: ModelArtifactStatus | undefined }) {
  const importFound = useMutation(orpc.models.import.mutationOptions());
  const download = useMutation(orpc.models.download.mutationOptions());
  const cancel = useMutation(orpc.models.cancel.mutationOptions());
  if (artifact === undefined) return null;
  const input = { artifactId: artifact.artifactId };
  const error = importFound.error ?? download.error ?? cancel.error;
  const going =
    artifact.phase === "downloading" ||
    artifact.phase === "verifying" ||
    artifact.phase === "importing";
  return (
    <span className="flex flex-col items-start gap-xxs">
      <span className="flex items-center gap-s">
        {m.settings_dictate_cleanup_mac_model({ name: artifact.displayName })}
        {going ? (
          <span className="flex items-center gap-s text-cte-text-muted">
            {artifact.progress === null ? "…" : `${Math.round(artifact.progress * 100)} %`}
            {artifact.phase === "downloading" ? (
              <Button variant="ghost" onClick={() => cancel.mutate({ ...input, discard: false })}>
                {m.settings_dictate_model_cancel()}
              </Button>
            ) : null}
          </span>
        ) : artifact.found !== null ? (
          // Already on this Mac (an earlier download, the bench's copy): taken, checked by its sha256.
          <Button
            variant="secondary"
            isPending={importFound.isPending}
            onClick={() => importFound.mutate(input)}
          >
            {m.settings_dictate_model_import()}
          </Button>
        ) : (
          <Button
            variant="ghost"
            isPending={download.isPending}
            aria-label={m.settings_dictate_model_download_named({ name: artifact.displayName })}
            onClick={() => download.mutate(input)}
          >
            <DownloadIcon />
            {formatBytes(artifact.sizeBytes, getLocale())}
          </Button>
        )}
      </span>
      {error === null && artifact.problem === null ? null : (
        <span role="alert" className="text-body-xs text-error">
          {error === null ? artifact.problem?.message : errorMessage(error)}
        </span>
      )}
    </span>
  );
}
