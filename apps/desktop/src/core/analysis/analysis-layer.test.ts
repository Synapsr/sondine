import { describe, expect, it } from "vitest";
import { fakeEngine } from "../../../test/fake-engine";
import { engineSlot } from "./analysis-layer";

describe("this Mac's engine slot", () => {
  it("keeps one engine per key, and lists the one it replaced until its unload has ended", async () => {
    const slot = engineSlot();
    const full = fakeEngine();
    await full.load();
    let finish = () => undefined as void;
    // Its request stops and its processes exit only after a while.
    const unloading = new Promise<void>((resolve) => (finish = resolve));
    const slowUnload = full.unload;
    full.unload = async () => {
      await unloading;
      await slowUnload();
    };
    expect(slot.keep("nemotron", () => full)).toBe(full);
    expect(slot.keep("nemotron", () => fakeEngine())).toBe(full);
    const light = fakeEngine();
    expect(slot.keep("light", () => light)).toBe(light);
    expect(slot.retiring()).toEqual([full]);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(slot.retiring()).toEqual([]);
    expect(full.state()).toBe("absent");
  });
});
