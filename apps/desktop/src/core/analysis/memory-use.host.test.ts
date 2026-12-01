import { describe, expect, it } from "vitest";
import { readAppCompressed, readVmCounts } from "./memory-use";

// The real vm_stat, top and ps of this Mac, through the production limits.
// Not part of `pnpm check`: `top` takes about a second on an idle Mac and
// tens of seconds on a loaded one, past its 10 s limit, so the result would
// depend on what else runs. `pnpm test:host` sets SONDINE_HOST_CHECK; run it
// on a quiet Mac after a macOS update, to see that the tools still print what
// memory-use.ts parses. memory-use.test.ts checks the parsing on a recorded
// output of each tool.
describe.skipIf(process.env["SONDINE_HOST_CHECK"] !== "1" || process.platform !== "darwin")(
  "what this Mac's tools print",
  () => {
    it("reads this Mac", { timeout: 20_000 }, async () => {
      const vm = await readVmCounts();
      expect(vm?.uncompressedBytes).toBeGreaterThan(0);
      expect(vm?.compressedBytes).toBeGreaterThanOrEqual(0);
      const reading = await readAppCompressed();
      expect(reading).not.toBeNull();
      expect(reading?.compressed.size).toBeGreaterThan(0);
      expect(reading?.processes.size).toBeGreaterThan(10);
    });
  },
);
