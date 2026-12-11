import type { DictationStatus } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { fnKeyOf, withFnKey } from "./fn-key";

// What macOS does with Fn (ADR 056): read, never guessed, so Settings warns
// only when Fn still has an action of its own.

const status = (...shortcuts: DictationStatus["settings"]["shortcuts"]): DictationStatus => ({
  settings: {
    enabled: true,
    shortcuts,
    mode: "hold-or-double-tap",
    model: "parakeet",
    language: "auto",
    sounds: true,
    escapeHoldMs: 1000,
    output: "paste",
    pasteLast: null,
    cleanup: "off",
    cleanupWith: "mac",
  },
  models: [],
  native: null,
  fnKey: null,
  hasLast: false,
  cleanup: { mac: "missing", macTooSlow: false, macModel: "qwen3.5-4b-q4km", claude: "consent" },
});

describe("Fn's action in macOS", () => {
  it("reads « Press 🌐 key to » as System Settings writes it", () => {
    // `defaults read com.apple.HIToolbox AppleFnUsageType`, one value per choice.
    expect(fnKeyOf("0\n")).toBe("nothing");
    expect(fnKeyOf("1\n")).toBe("input-source");
    expect(fnKeyOf("2\n")).toBe("emoji");
    expect(fnKeyOf("3\n")).toBe("dictation");
    // Unknown to this build: not said rather than said wrong.
    expect(fnKeyOf("7\n")).toBeNull();
    expect(fnKeyOf("")).toBeNull();
  });

  it("reads it only while Fn is a shortcut, and again at each status", async () => {
    let reads = 0;
    let value: "nothing" | "emoji" = "emoji";
    const read = async () => {
      reads += 1;
      return value;
    };
    const chord = status({ kind: "chord", keyCode: 2, modifiers: ["option"] });
    expect((await withFnKey(chord, read)).fnKey).toBeNull();
    expect(reads).toBe(0);
    const fn = status(
      { kind: "chord", keyCode: 2, modifiers: ["option"] },
      { kind: "key", key: "fn" },
    );
    expect((await withFnKey(fn, read)).fnKey).toBe("emoji");
    // The user chose « Do Nothing » in Keyboard, then came back.
    value = "nothing";
    expect((await withFnKey(fn, read)).fnKey).toBe("nothing");
    expect(reads).toBe(2);
  });
});
