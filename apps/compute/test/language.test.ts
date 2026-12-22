import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

// The choice needs Python's standard library alone, so its own tests run here,
// on the golden examples the Mac's worker answers too.
it("worker.py hears the language the Mac's worker hears", async () => {
  const cwd = fileURLToPath(new URL("../dicow-worker/", import.meta.url));
  const { stderr } = await promisify(execFile)("python3", ["-B", "worker_test.py"], { cwd });
  expect(stderr).toMatch(/^OK$/mu);
});
