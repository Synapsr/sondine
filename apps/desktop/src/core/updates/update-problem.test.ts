import { ModelStoreError } from "@sondine/engines";
import { describe, expect, it } from "vitest";
import { UpdateFailure } from "./update-manager";
import { UpdateRefusal } from "./update-package";
import { downloadProblem } from "./update-problem";

const enospc = (syscall: string) =>
  Object.assign(new Error(`ENOSPC: no space left on device, ${syscall} '/updates'`), {
    code: "ENOSPC",
    syscall,
  });

describe("what preparing an update says went wrong (ADR 045)", () => {
  it.each(["mkdir", "write", "rename"])(
    "says a full disk on %s, and never refuses the archive for it",
    (syscall) => {
      expect(downloadProblem(enospc(syscall))).toMatchObject({
        problem: "disk_full",
        final: false,
      });
    },
  );

  it("finds a full disk behind another error", () => {
    const wrapped = new Error("unpacking failed", { cause: enospc("write") });
    expect(downloadProblem(wrapped)).toMatchObject({ problem: "disk_full", final: false });
  });

  it("keeps the rest as it was", () => {
    expect(downloadProblem(new ModelStoreError("hash_mismatch", "bad"))).toMatchObject({
      problem: "corrupt",
      final: true,
    });
    expect(downloadProblem(new UpdateRefusal("signature", "no"))).toMatchObject({
      problem: "signature",
      final: true,
    });
    expect(downloadProblem(new UpdateRefusal("disk_full", "full"))).toMatchObject({
      problem: "disk_full",
      final: false,
    });
    const failure = new UpdateFailure("macos", true, "27.0");
    expect(downloadProblem(failure)).toBe(failure);
    const other = new Error("EACCES");
    expect(downloadProblem(other)).toBe(other);
  });
});
