import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

// readable.py's own tests need Python's standard library alone, so they run
// here with the rest: the golden examples it shares with the Mac's module, and
// what becomes of a transcript when its process fails.
it("readable.py answers the golden examples and never costs a transcript", async () => {
  const cwd = fileURLToPath(new URL("../dicow-worker/", import.meta.url));
  const { stderr } = await promisify(execFile)("python3", ["-B", "readable_test.py"], { cwd });
  expect(stderr).toMatch(/^OK$/mu);
});
