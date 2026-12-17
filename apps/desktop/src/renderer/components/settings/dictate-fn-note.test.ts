import { describe, expect, it } from "vitest";
import { m } from "../../paraglide/messages.js";
import { fnKeyNote } from "./dictate-fn-note";

// Settings ▸ Dictée with Fn as the shortcut (Téo, 0.19.0): the line under it
// follows what macOS does with Fn, read, and says « Fn », never an emoji.

const emoji = /\p{Extended_Pictographic}/u;

describe("the line under Fn", () => {
  it("is gone once macOS does nothing with Fn", () => {
    expect(fnKeyNote("nothing")).toBeNull();
  });

  it("says what Fn does today, the clash with macOS's dictation plainly", () => {
    expect(fnKeyNote("emoji")).toBe(m.settings_dictate_fn_emoji());
    expect(fnKeyNote("input-source")).toBe(m.settings_dictate_fn_input_source());
    expect(fnKeyNote("dictation")).toBe(m.settings_dictate_fn_dictation());
    // Never set, or not readable: macOS may still give it an action.
    expect(fnKeyNote(null)).toBe(m.settings_dictate_fn_unknown());
  });

  it("writes Fn, never 🌐", () => {
    for (const locale of ["fr", "en"] as const) {
      const words = [
        m.settings_dictate_key_fn({}, { locale }),
        m.settings_dictate_fn_emoji({}, { locale }),
        m.settings_dictate_fn_input_source({}, { locale }),
        m.settings_dictate_fn_dictation({}, { locale }),
        m.settings_dictate_fn_unknown({}, { locale }),
      ];
      expect(words[0]).toBe("Fn");
      for (const text of words) {
        expect(text, text).not.toMatch(emoji);
        expect(text, text).toContain("Fn");
      }
    }
  });
});
