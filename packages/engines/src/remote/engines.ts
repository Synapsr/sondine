import type { AsrCapabilities, EngineManifest } from "../contract.ts";
import { DICOW_CAPABILITIES, DICOW_MANIFEST, DICOW_MODEL_SHA256 } from "../dicow.ts";
import { NEMOTRON_ARTIFACT } from "../models/catalog.ts";
import { NEMOTRON_CAPABILITIES, NEMOTRON_MANIFEST } from "../nemotron.ts";

// Pinned engines a compute server (apps/compute) may serve and a Mac client
// will accept (ADR 040, ADR 065). Any other model or version is refused with
// `server_mismatch`.

export type RemoteEngineName = "nemotron" | "dicow";

export interface RemoteEngineSpec {
  readonly name: RemoteEngineName;
  readonly modelSha256: string;
  readonly engineVersion: string;
  readonly manifest: EngineManifest;
  readonly capabilities: AsrCapabilities;
}

export const REMOTE_ENGINES: Readonly<Record<RemoteEngineName, RemoteEngineSpec>> = {
  nemotron: {
    name: "nemotron",
    modelSha256: NEMOTRON_ARTIFACT.sha256,
    engineVersion: NEMOTRON_MANIFEST.version,
    manifest: NEMOTRON_MANIFEST,
    capabilities: NEMOTRON_CAPABILITIES,
  },
  dicow: {
    name: "dicow",
    modelSha256: DICOW_MODEL_SHA256,
    engineVersion: DICOW_MANIFEST.version,
    manifest: DICOW_MANIFEST,
    capabilities: DICOW_CAPABILITIES,
  },
};

export const REMOTE_ENGINE_LIST: readonly RemoteEngineSpec[] = [
  REMOTE_ENGINES.nemotron,
  REMOTE_ENGINES.dicow,
];

/** Matches a server's `hello` or a job's identity against the allowlisted remote engines. */
export function remoteEngineFor(
  modelSha256: string,
  engineVersion: string,
): RemoteEngineSpec | undefined {
  return REMOTE_ENGINE_LIST.find(
    (spec) => spec.modelSha256 === modelSha256 && spec.engineVersion === engineVersion,
  );
}
