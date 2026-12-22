import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  MODEL_CATALOG,
  NEMOTRON_ARTIFACT,
  READABLE_MODEL_ARTIFACT,
  READABLE_VOCABULARY_ARTIFACT,
  REMOVED_ARTIFACTS,
  catalogArtifact,
} from "./catalog.ts";

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

describe("model catalog", () => {
  it("keeps each license text byte-exact", () => {
    for (const artifact of MODEL_CATALOG) {
      expect(sha256(artifact.license.text), artifact.artifactId).toBe(artifact.license.sha256);
    }
  });

  it("pins every artifact to one upstream revision and hash", () => {
    const ids = MODEL_CATALOG.map((artifact) => `${artifact.artifactId}@${artifact.version}`);
    expect(new Set(ids).size).toBe(ids.length);
    for (const artifact of MODEL_CATALOG) {
      expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(artifact.url).toMatch(/^https:\/\/huggingface\.co\/.+\/resolve\/[0-9a-f]{40}\//);
      // Who made it: a copyright line, or the authors as a card without one names them.
      expect(artifact.notices).toMatch(/Copyright|developed by/);
    }
  });

  it("knows where Hex keeps each dictation model, under its upstream name", () => {
    const dictation = MODEL_CATALOG.filter((artifact) => artifact.role === "dictation");
    expect(dictation).toHaveLength(5);
    for (const artifact of dictation) {
      const upstreamName = artifact.url.split("/").at(-1);
      expect(artifact.knownLocations).toContain(
        `Library/Application Support/hex/models/${upstreamName}`,
      );
      // ADR 056: nothing of dictation is bundled.
      expect(artifact.distribution).toBe("user-download");
    }
  });

  it("deletes only what no engine reads: a removed artifact is in the catalog no more", () => {
    for (const removed of REMOVED_ARTIFACTS) {
      expect(
        catalogArtifact(removed.artifactId, removed.version),
        removed.artifactId,
      ).toBeUndefined();
    }
  });

  it("finds an artifact by id, with or without its version", () => {
    expect(catalogArtifact(NEMOTRON_ARTIFACT.artifactId)).toBe(NEMOTRON_ARTIFACT);
    expect(catalogArtifact(NEMOTRON_ARTIFACT.artifactId, NEMOTRON_ARTIFACT.version)).toBe(
      NEMOTRON_ARTIFACT,
    );
    expect(catalogArtifact(NEMOTRON_ARTIFACT.artifactId, "0")).toBeUndefined();
    expect(catalogArtifact("whisper")).toBeUndefined();
  });
});

describe("the readable model's pin (ADR 067)", () => {
  it("is one Hugging Face revision for both files: their URL, their version and their notices", () => {
    const revisions = [READABLE_MODEL_ARTIFACT, READABLE_VOCABULARY_ARTIFACT].map((artifact) => {
      const revision = /\/resolve\/([0-9a-f]{40})\//u.exec(artifact.url)?.[1];
      expect(revision).toBeDefined();
      expect(artifact.url).toContain(
        "https://huggingface.co/Synapsr/xlm-roberta-punctuation-truecase-int8/",
      );
      expect(artifact.version).toBe(revision?.slice(0, 7));
      expect(artifact.notices).toContain(`(revision ${revision ?? ""})`);
      return revision;
    });
    expect(new Set(revisions).size).toBe(1);
  });
});
