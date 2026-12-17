import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { startFakeHelper, type FakePermissions } from "./fake-helper";

// `fake-helper serve --socket <path> --data <dir>`, the same command line as
// `sondine-audio serve`. Like the real helper it exits when its stdin closes
// (main's lifetime pipe), on SIGTERM, or after acknowledging `shutdown`.
// `SONDINE_FAKE_PERMISSIONS_FILE` names a file holding what the permissions
// say (ask, granted, denied, restricted), read at each start: the flow lab
// changes it between steps (ADR 049).

const { positionals, values } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: { socket: { type: "string" }, data: { type: "string" } },
});
if (positionals[0] !== "serve" || values.socket === undefined || values.data === undefined) {
  console.error("usage: fake-helper serve --socket <path> --data <dir>");
  process.exit(64);
}

let exiting = false;
const exit = (reason: string) => {
  if (exiting) return;
  exiting = true;
  console.log(`[fake-helper] exit ${reason}`);
  void helper.close().finally(() => process.exit(0));
};

const PERMISSIONS: readonly FakePermissions[] = ["ask", "granted", "denied", "restricted"];
const permissionsFile = process.env["SONDINE_FAKE_PERMISSIONS_FILE"];
const given =
  permissionsFile !== undefined && existsSync(permissionsFile)
    ? readFileSync(permissionsFile, "utf8").trim()
    : null;
const permissions = PERMISSIONS.find((candidate) => candidate === given);

/** The Mac's continuous clock now (time since boot, sleep included), which sondine-annotate reads. */
function macContinuousNs(): bigint {
  const boot = /sec = (\d+), usec = (\d+)/u.exec(
    execFileSync("sysctl", ["-n", "kern.boottime"]).toString(),
  );
  const bootNs = BigInt(boot?.[1] ?? "0") * 1_000_000_000n + BigInt(boot?.[2] ?? "0") * 1_000n;
  return BigInt(Date.now()) * 1_000_000n - bootNs;
}

const helper = await startFakeHelper({
  ...(process.env["SONDINE_FAKE_CALL"] === "1" ? { continuousNs: macContinuousNs() } : {}),
  socketPath: values.socket,
  ...(permissions === undefined ? {} : { permissions }),
  autoplay: { commitEveryMs: 2_000, healthEveryMs: 10_000 },
  onShutdown: () => setTimeout(() => exit("shutdown"), 50),
});
console.log(
  `[fake-helper] serving ${values.socket} session ${helper.sessionId} pid ${process.pid}`,
);

// `SONDINE_FAKE_CALL=1` (the annotation lab, ADR 065): a call in Zoom on the
// microphone from the first listening on, so the conversation is a recorded call.
if (process.env["SONDINE_FAKE_CALL"] === "1") {
  const waiting = setInterval(() => {
    if (helper.connections() === 0 || helper.micRun() === null) return;
    clearInterval(waiting);
    helper.emit({
      type: "call",
      callId: randomUUID(),
      state: "active",
      at: helper.clockNow(),
      bundleId: "us.zoom.xos",
      via: "call-app",
      inputDeviceUid: "BuiltInMicrophoneDevice",
    });
    // What the island and the annotation key follow (call offers, ADR 036).
    helper.emit({
      type: "call.seen",
      callId: randomUUID(),
      state: "active",
      at: helper.clockNow(),
      bundleId: "us.zoom.xos",
      name: "Zoom",
      via: "call-app",
    });
    console.log("[fake-helper] call started in us.zoom.xos");
  }, 500);
}

process.stdin.on("end", () => exit("stdin closed"));
process.stdin.on("error", () => exit("stdin error"));
process.stdin.resume();
process.once("SIGTERM", () => exit("SIGTERM"));
process.once("SIGINT", () => exit("SIGINT"));
