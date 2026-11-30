import { describe, expect, it } from "vitest";
import { callAppGroup, oneAppleCall, shownCallApp } from "./call-apps";

describe("Apple's calls", () => {
  it("are shown as the iPhone or FaceTime, never a daemon", () => {
    expect(shownCallApp("com.apple.TelephonyUtilities")).toEqual({
      bundleId: "com.apple.mobilephone",
      name: "iPhone",
    });
    expect(shownCallApp("com.apple.mobilephone")?.name).toBe("iPhone");
    expect(shownCallApp("com.apple.avconferenced")).toEqual({
      bundleId: "com.apple.FaceTime",
      name: "FaceTime",
    });
    expect(shownCallApp("us.zoom.xos")).toBeNull();
  });

  it("are one in a conversation, the iPhone's when it is there", () => {
    expect(oneAppleCall(["com.apple.FaceTime", "us.zoom.xos", "com.apple.mobilephone"])).toEqual([
      "com.apple.mobilephone",
      "us.zoom.xos",
      "com.apple.mobilephone",
    ]);
    expect(oneAppleCall(["com.apple.FaceTime"])).toEqual(["com.apple.FaceTime"]);
  });

  it("group every Apple call process, and no other app", () => {
    expect(callAppGroup("com.apple.avconferenced")).toContain("com.apple.TelephonyUtilities");
    expect(callAppGroup("us.zoom.xos")).toEqual(["us.zoom.xos"]);
  });
});
