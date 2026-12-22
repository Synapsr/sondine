import type { PermissionState } from "@sondine/api";
import { describe, expect, it } from "vitest";
import {
  firstPick,
  firstRunRedirect,
  openingStep,
  modelStepContinues,
  nextStep,
  permissionOffer,
  previousStep,
  serverAction,
  startNotes,
  stepIndex,
  WELCOME_STEPS,
} from "./welcome-steps";

const permission = (status: PermissionState["status"]): PermissionState => ({
  status,
  evidence: "not-checked",
});

describe("first run", () => {
  it("goes through six steps in order, the voice read after the model (ADR 037)", () => {
    expect(WELCOME_STEPS).toEqual([
      "welcome",
      "statistics",
      "permissions",
      "model",
      "voice",
      "start",
    ]);
    expect(stepIndex("model")).toBe(3);
    expect(nextStep("welcome")).toBe("statistics");
    expect(nextStep("statistics")).toBe("permissions");
    expect(nextStep("permissions")).toBe("model");
    expect(nextStep("model")).toBe("voice");
    expect(nextStep("voice")).toBe("start");
    expect(nextStep("start")).toBeNull();
    expect(previousStep("permissions")).toBe("statistics");
    expect(previousStep("welcome")).toBeNull();
  });

  it("asks for a permission, sends to System Settings once refused, and stops when restricted", () => {
    expect(permissionOffer(permission("granted-verified"))).toBe("granted");
    expect(permissionOffer(permission("granted"))).toBe("granted");
    expect(permissionOffer(permission("not-determined"))).toBe("ask");
    expect(permissionOffer(permission("unknown"))).toBe("ask");
    expect(permissionOffer(permission("denied"))).toBe("settings");
    expect(permissionOffer(permission("restricted"))).toBe("restricted");
  });

  it("says before starting what will not be recorded or transcribed", () => {
    expect(
      startNotes({ microphone: permission("granted"), systemAudio: permission("denied") }, false),
    ).toEqual({ missing: ["systemAudio"], noModel: true });
    expect(startNotes(null, true)).toEqual({ missing: [], noModel: false });
  });

  it("lets the model step continue without transcription", () => {
    expect(modelStepContinues(false, false)).toBe("without-model");
    expect(modelStepContinues(false, true)).toBe("continue");
    expect(modelStepContinues(true, false)).toBe("continue");
  });

  it("picks first the place in force, never a Mac too small for the model (ADR 040)", () => {
    expect(firstPick("device", false)).toBe("device");
    expect(firstPick("device", true)).toBeNull();
    expect(firstPick("beta", true)).toBe("beta");
    expect(firstPick("own", false)).toBe("own");
    // The efficient engine, and the light transcription, stay once the user picked them.
    expect(firstPick("efficient", true)).toBe("efficient");
    expect(firstPick("light", true)).toBe("light");
  });

  it("asks a server's consent on its own screen, and goes on once it is in force", () => {
    expect(serverAction("beta", "device", false)).toBe("join");
    expect(serverAction("beta", "own", true)).toBe("join");
    expect(serverAction("beta", "beta", false)).toBe("continue");
    expect(serverAction("own", "device", false)).toBe("connect");
    expect(serverAction("own", "beta", true)).toBe("use");
    expect(serverAction("own", "own", true)).toBe("continue");
  });
});

describe("the first run seen again (ADR 037 amended)", () => {
  const go = (completed: boolean, path: string, again = false, development = false) =>
    firstRunRedirect({ completed, path, again, development });

  it("leads to the first run until it is done, and away from it after", () => {
    expect(go(false, "/")).toBe("/welcome");
    expect(go(false, "/welcome")).toBeNull();
    expect(go(false, "/design-system", false, true)).toBeNull();
    expect(go(true, "/welcome")).toBe("/");
    expect(go(true, "/settings/general")).toBeNull();
  });

  it("opens again from Settings once done, at its first step", () => {
    expect(go(true, "/welcome", true)).toBeNull();
    // Not done yet, `again` changes nothing: the saved step is where it was left.
    expect(go(false, "/welcome", true)).toBeNull();
    expect(openingStep(true, "start")).toBe("welcome");
    expect(openingStep(false, "model")).toBe("model");
  });
});
