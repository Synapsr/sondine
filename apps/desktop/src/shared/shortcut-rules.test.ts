import { describe, expect, it } from "vitest";
import {
  bindingProblem,
  chordOf,
  firstConflict,
  overridesProblem,
  parseBinding,
  SHORTCUT_IDS,
  SHORTCUT_RULES,
  withoutPlaces,
} from "./shortcut-rules";

// The rules the window, core and main share: a key is written as it reads,
// never as its place; the Mac's own keys and plain keys from any app are
// refused; two actions never share a key where both can fire.

describe("a binding", () => {
  it("reads as modifiers and one key, « Mod » as ⌘", () => {
    expect(parseBinding("Mod+Shift+k")).toEqual({
      meta: true,
      control: false,
      alt: false,
      shift: true,
      key: "K",
    });
    expect(parseBinding("Mod++")?.key).toBe("+");
    expect(parseBinding("ArrowLeft")?.key).toBe("ArrowLeft");
    expect(chordOf("Control+Alt+Mod+V")).toBe(chordOf("Meta+Control+Alt+v"));
  });

  it("is never a key's place, a modifier alone, two keys, or a character outside ASCII", () => {
    for (const binding of ["Mod+[KeyL]", "Mod+Shift", "Mod+K+J", "Alt+√", "", "Mod+"]) {
      expect([binding, parseBinding(binding)]).toEqual([binding, null]);
    }
  });

  it("reads an older version's places as the keys there", () => {
    expect(withoutPlaces("Mod+[KeyL]")).toBe("Mod+L");
    expect(withoutPlaces("[ArrowLeft]")).toBe("ArrowLeft");
    expect(withoutPlaces("Mod+[Equal]")).toBe("Mod+=");
    expect(withoutPlaces("Mod+[IntlBackslash]")).toBeNull();
    expect(withoutPlaces("Mod+K")).toBe("Mod+K");
  });
});

describe("the keys refused", () => {
  it("keeps the Mac's own keys for the Mac", () => {
    for (const binding of ["Mod+Q", "Meta+W", "Mod+C", "Mod+V", "Mod+Z", "Mod+A", "Mod+H"]) {
      expect([binding, bindingProblem("theme.toggle", binding)]).toEqual([binding, "reserved"]);
    }
    expect(bindingProblem("theme.toggle", "Mod+Shift+Q")).toBeNull();
  });

  it("needs ⌘, ⌃ or ⌥ for a key that works from any app", () => {
    expect(bindingProblem("context.paste", "A")).toBe("needs-modifier");
    expect(bindingProblem("context.paste", "Shift+F5")).toBe("needs-modifier");
    expect(bindingProblem("context.paste", "Control+Alt+V")).toBeNull();
    // In the window, a plain key is fine: never while typing.
    expect(bindingProblem("player.toggle", "K")).toBeNull();
  });

  it("needs a key that types a character for the annotation key", () => {
    for (const binding of ["Control+Alt+Mod+F5", "Control+Alt+Mod+ArrowLeft", "Mod+Alt++"]) {
      expect([binding, bindingProblem("annotation.start", binding)]).toEqual([
        binding,
        "needs-character",
      ]);
    }
    expect(bindingProblem("annotation.start", "Control+Alt+Mod+;")).toBeNull();
    expect(bindingProblem("annotation.start", "Shift+A")).toBe("needs-modifier");
    // Other actions keep their named keys.
    expect(bindingProblem("context.paste", "Control+Alt+F5")).toBeNull();
  });
});

describe("two actions on one key", () => {
  it("clash where both can fire, a default's second key included", () => {
    expect(firstConflict({})).toBeNull();
    expect(firstConflict({ "theme.toggle": "Meta+K" })).toEqual(["theme.toggle", "search.open"]);
    // ⌘+ zooms the calendar while ⌘= is kept: the search cannot have it.
    expect(firstConflict({ "search.open": "Mod++" })).toEqual(["search.open", "calendar.zoomIn"]);
    expect(firstConflict({ "search.open": "Mod++", "calendar.zoomIn": "Mod+I" })).toBeNull();
  });

  it("never clash between a page and the player, or two pages", () => {
    expect(firstConflict({ "settings.find": "Mod+1" })).toBeNull();
    expect(SHORTCUT_RULES["calendar.previous"].defaultBinding).toBe(
      SHORTCUT_RULES["player.back"].defaultBinding,
    );
  });
});

describe("what core keeps", () => {
  it("refuses unknown actions, malformed keys, the Mac's keys, plain keys from any app, and clashes", () => {
    expect(overridesProblem({ "nope.action": "Mod+L" })).toEqual({
      id: "nope.action",
      problem: "unknown-action",
    });
    expect(overridesProblem({ "theme.toggle": "Mod+[KeyL]" })).toMatchObject({
      problem: "invalid",
    });
    expect(overridesProblem({ "theme.toggle": "Mod+Q" })).toMatchObject({ problem: "reserved" });
    expect(overridesProblem({ "context.paste": "A" })).toMatchObject({
      problem: "needs-modifier",
    });
    expect(overridesProblem({ "annotation.start": "Control+Alt+Mod+K" })).toEqual({
      id: "recent.keep",
      problem: "conflict",
      with: "annotation.start",
    });
    expect(overridesProblem({ "theme.toggle": "Mod+L", "agent.open": "Meta+L" })).toEqual({
      id: "theme.toggle",
      problem: "conflict",
      with: "agent.open",
    });
  });

  it("keeps every default, a key unbound, and a new key", () => {
    expect(overridesProblem({})).toBeNull();
    expect(overridesProblem({ "recent.keep": null, "settings.open": "Mod+;" })).toBeNull();
    for (const id of SHORTCUT_IDS) {
      const binding = SHORTCUT_RULES[id].defaultBinding;
      if (binding !== null) expect([id, bindingProblem(id, binding)]).toEqual([id, null]);
    }
  });
});
