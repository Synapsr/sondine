import {
  DIARIZER_ARTIFACT,
  DICOW_Q8_ARTIFACT,
  READABLE_MODEL_ARTIFACT,
  READABLE_VOCABULARY_ARTIFACT,
  type CatalogArtifact,
  type InstalledArtifact,
} from "@sondine/engines";
import { describe, expect, it } from "vitest";
import { fakeEngine } from "../../../test/fake-engine";
import { dicowFiles, engineSlot } from "./analysis-layer";

describe("this Mac's engine slot", () => {
  it("keeps one engine per key, and lists the one it replaced until its unload has ended", async () => {
    const slot = engineSlot();
    const full = fakeEngine();
    await full.load();
    let finish = () => undefined as void;
    // Its request stops and its processes exit only after a while.
    const unloading = new Promise<void>((resolve) => (finish = resolve));
    const slowUnload = full.unload;
    full.unload = async () => {
      await unloading;
      await slowUnload();
    };
    expect(slot.keep("nemotron", () => full)).toBe(full);
    expect(slot.keep("nemotron", () => fakeEngine())).toBe(full);
    const dicow = fakeEngine();
    expect(slot.keep("dicow", () => dicow)).toBe(dicow);
    expect(slot.retiring()).toEqual([full]);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(slot.retiring()).toEqual([]);
    expect(full.state()).toBe("absent");
  });
});

describe("DiCoW's files on this Mac", () => {
  const installedAs = (artifact: CatalogArtifact): InstalledArtifact => ({
    artifactId: artifact.artifactId,
    version: artifact.version,
    dir: `/models/${artifact.artifactId}`,
    path: `/models/${artifact.artifactId}/${artifact.fileName}`,
    sizeBytes: artifact.sizeBytes,
    sha256: artifact.sha256,
    licenseId: artifact.license.id,
  });
  const on = (artifacts: readonly CatalogArtifact[]) => {
    const present = new Map(
      artifacts.map((artifact) => [artifact.artifactId, installedAs(artifact)]),
    );
    return (artifactId: string) => present.get(artifactId) ?? null;
  };
  const binary =
    "/Applications/Sondine.app/Contents/Helpers/Sondine Readable.app/Contents/MacOS/sondine-readable";

  it("runs DiCoW without its capitals and punctuation when their download failed, and with them once it succeeds", () => {
    let installed = on([DICOW_Q8_ARTIFACT, DIARIZER_ARTIFACT]);
    const files = dicowFiles((id) => installed(id), DICOW_Q8_ARTIFACT, binary);
    expect(files?.model.artifactId).toBe(DICOW_Q8_ARTIFACT.artifactId);
    expect(files?.diarizer.artifactId).toBe(DIARIZER_ARTIFACT.artifactId);
    expect(files?.readable()).toBeNull();
    // A retry that installs them: read at the next request, the engine unchanged.
    installed = on([
      DICOW_Q8_ARTIFACT,
      DIARIZER_ARTIFACT,
      READABLE_MODEL_ARTIFACT,
      READABLE_VOCABULARY_ARTIFACT,
    ]);
    expect(files?.readable()).toMatchObject({
      binary,
      model: { artifactId: READABLE_MODEL_ARTIFACT.artifactId },
      vocabulary: { artifactId: READABLE_VOCABULARY_ARTIFACT.artifactId },
    });
  });

  it("needs DiCoW's weights and the diarizer, never the readable model alone", () => {
    expect(dicowFiles(on([DIARIZER_ARTIFACT]), DICOW_Q8_ARTIFACT, binary)).toBeNull();
    expect(dicowFiles(on([DICOW_Q8_ARTIFACT]), DICOW_Q8_ARTIFACT, binary)).toBeNull();
    expect(
      dicowFiles(
        on([READABLE_MODEL_ARTIFACT, READABLE_VOCABULARY_ARTIFACT]),
        DICOW_Q8_ARTIFACT,
        binary,
      ),
    ).toBeNull();
    const withoutHelper = dicowFiles(
      on([
        DICOW_Q8_ARTIFACT,
        DIARIZER_ARTIFACT,
        READABLE_MODEL_ARTIFACT,
        READABLE_VOCABULARY_ARTIFACT,
      ]),
      DICOW_Q8_ARTIFACT,
      null,
    );
    expect(withoutHelper).not.toBeNull();
    expect(withoutHelper?.readable()).toBeNull();
  });
});
