import { describe, expect, it } from "vitest";
import { stopTarget } from "../scripts/ux/stop-launch.ts";

// The UX scripts stop the app they launched (scripts/ux/stop-launch.ts): its
// process group only when it is the launch's own, never the script's or its
// parent's.

describe("stopTarget", () => {
  it("stops the group the launched process leads", () => {
    expect(stopTarget(4_200, 4_200, [100, 99])).toEqual({ group: 4_200 });
  });

  it("stops the launched process alone when it leads no group of its own", () => {
    expect(stopTarget(4_200, 100, [100, 99])).toEqual({ pid: 4_200 });
  });

  it("never stops the script's group or its parent's", () => {
    expect(stopTarget(100, 100, [100, 99])).toEqual({ pid: 100 });
    expect(stopTarget(99, 99, [100, 99])).toEqual({ pid: 99 });
  });
});
