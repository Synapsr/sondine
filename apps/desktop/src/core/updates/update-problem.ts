import { ModelStoreError } from "@sondine/engines";
import { diskFull, UpdateFailure } from "./update-manager";
import { UpdateRefusal } from "./update-package";

// What went wrong preparing an update, as the user reads it (ADR 045). A full
// disk, at any step (a folder made, bytes written, a file renamed, the app
// unpacked), is `disk_full` and never final: the same archive is tried again
// once there is room, it is not refused.

/** An `UpdateFailure` for what the download, the unpacking or the checks threw. */
export function downloadProblem(error: unknown): unknown {
  if (error instanceof UpdateFailure) return error;
  if (error instanceof UpdateRefusal) {
    return new UpdateFailure(error.problem, error.problem !== "disk_full", error.message);
  }
  if (diskFull(error)) {
    return new UpdateFailure("disk_full", false, error instanceof Error ? error.message : "ENOSPC");
  }
  if (!(error instanceof ModelStoreError)) return error;
  switch (error.code) {
    case "disk_full":
      return new UpdateFailure("disk_full", false, error.message);
    case "network":
      return new UpdateFailure("network", false, error.message);
    case "http_status":
      return new UpdateFailure("refused", false, error.message);
    case "hash_mismatch":
    case "size_mismatch":
    case "too_large":
      return new UpdateFailure("corrupt", true, error.message);
    default:
      return new UpdateFailure("bad_response", false, error.message);
  }
}
