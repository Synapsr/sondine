import { describe, expect, it } from "vitest";
import {
  actionOnChord,
  devCleanup,
  dictationBinding,
  registryActionOnDictation,
} from "./dictation-keys";

// ⌃⌥⌘V: the default of « Coller dans la conversation » (context.paste).
const CONTEXT_PASTE = { keyCode: 9, modifiers: ["command", "control", "option"] } as const;

describe("the dictation's keys beside the app's", () => {
  it("writes a chord as the registry writes keys", () => {
    expect(dictationBinding({ keyCode: 49, modifiers: ["control", "option"] })).toBe(
      "Control+Alt+Space",
    );
  });

  it("finds the app's action on a dictation chord, its default included", () => {
    expect(actionOnChord(CONTEXT_PASTE, {})).toBe("context.paste");
    expect(actionOnChord(CONTEXT_PASTE, { "context.paste": "Control+Alt+Mod+P" })).toBeNull();
  });

  it("refuses a reset that gives back a default the dictation holds", () => {
    // « Rétablir » drops the override: the default comes back, on the dictation's key.
    expect(registryActionOnDictation({}, [CONTEXT_PASTE])).toBe("context.paste");
    expect(
      registryActionOnDictation({ "context.paste": "Control+Alt+Mod+P" }, [CONTEXT_PASTE]),
    ).toBeNull();
  });

  it("shows this Mac's cleanup ready or too slow only in a development app that asked", () => {
    expect(devCleanup(false, { SONDINE_DEV_CLEANUP: "slow" })).toBe("slow");
    expect(devCleanup(false, { SONDINE_DEV_CLEANUP: "ready" })).toBe("ready");
    expect(devCleanup(true, { SONDINE_DEV_CLEANUP: "slow" })).toBeNull();
    expect(devCleanup(false, { SONDINE_DEV_CLEANUP: "1" })).toBeNull();
    expect(devCleanup(false, {})).toBeNull();
  });
});
