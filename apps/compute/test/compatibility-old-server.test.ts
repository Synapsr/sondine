import { NEMOTRON_ARTIFACT, NEMOTRON_MANIFEST } from "@sondine/engines";
import { listEngines } from "@sondine/engines/remote";
import { afterEach, expect, it, vi } from "vitest";
import { servePeer, transcribeOnce } from "./peers.ts";

// A server from before ADR 066, or a self-hosted one not updated: it cannot
// read `engines`, so it refuses it as any message it cannot read. Only the
// server imports `@sondine/engines/remote`; the Mac's code, inside the
// package, keeps the real schema.
vi.mock("@sondine/engines/remote", async (importOriginal) => {
  const wire = await importOriginal<typeof import("@sondine/engines/remote")>();
  return {
    ...wire,
    Open: {
      safeParse: (value: unknown) =>
        typeof value === "object" && value !== null && "kind" in value && value.kind === "engines"
          ? { success: false }
          : wire.Open.safeParse(value),
    },
  };
});

let stop: () => Promise<void> = async () => undefined;
afterEach(() => stop());

it("a new Mac with a server that names no engine records Nemotron, as before", async () => {
  const peer = await servePeer();
  stop = peer.stop;
  // The mock keeps the real client: this is the Mac asking.
  await expect(listEngines(peer.link)).resolves.toBeNull();
  const result = await transcribeOnce(peer.link);
  expect(result.text).toBe("bonjour");
  expect(result.provenance).toMatchObject({
    engineId: `${NEMOTRON_MANIFEST.id}:own`,
    engineVersion: NEMOTRON_MANIFEST.version,
    modelSha256: NEMOTRON_ARTIFACT.sha256,
  });
});
