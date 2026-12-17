import { describe, expect, it } from "vitest";
import { annotateShortcut, mainAccelerators, toAccelerator } from "./main-shortcuts";

describe("main's shortcuts", () => {
  it("spells a binding as Electron does", () => {
    expect(toAccelerator("Mod+,")).toBe("CommandOrControl+,");
    expect(toAccelerator("Control+Alt+Mod+V")).toBe("Control+Alt+CommandOrControl+V");
    expect(toAccelerator("Meta+Shift+k")).toBe("Shift+Command+K");
    expect(toAccelerator("Alt+ArrowLeft")).toBe("Alt+Left");
    expect(toAccelerator("Mod+F12")).toBe("CommandOrControl+F12");
    expect(toAccelerator("Mod++")).toBe("CommandOrControl+Plus");
    // A key recorded in Settings, as the window keeps it.
    expect(toAccelerator("Meta+L")).toBe("Command+L");
  });

  it("refuses a binding without a key, with two, or a key's place", () => {
    expect(toAccelerator("Mod+Shift")).toBeNull();
    expect(toAccelerator("Mod+K+J")).toBeNull();
    expect(toAccelerator("Mod+[KeyL]")).toBeNull();
  });

  it("keeps the defaults, takes the user's choice, and drops an unbound one", () => {
    expect(mainAccelerators({})).toEqual({
      settings: "CommandOrControl+,",
      paste: "Control+Alt+CommandOrControl+V",
      keep: "Control+Alt+CommandOrControl+K",
    });
    expect(mainAccelerators({ "settings.open": "Meta+L", "recent.keep": null })).toEqual({
      settings: "Command+L",
      paste: "Control+Alt+CommandOrControl+V",
      keep: null,
    });
  });

  it("never registers a key core should have refused: the defaults come back", () => {
    const defaults = mainAccelerators({});
    expect(mainAccelerators({ "context.paste": "A" })).toEqual(defaults);
    expect(mainAccelerators({ "settings.open": "Mod+Q" })).toEqual(defaults);
    expect(mainAccelerators({ "settings.open": "Mod+L", "agent.open": "Mod+L" })).toEqual(defaults);
  });

  it("hands sondine-annotate the annotation key as it reads it, Mod for ⌘", () => {
    expect(annotateShortcut({})).toBe("Control+Alt+Mod+A");
    // As the window keeps a recorded key.
    expect(annotateShortcut({ "annotation.start": "Control+Alt+Meta+N" })).toBe(
      "Control+Alt+Mod+N",
    );
    expect(annotateShortcut({ "annotation.start": "Shift+Meta+;" })).toBe("Shift+Mod+;");
    expect(annotateShortcut({ "annotation.start": null })).toBeNull();
    // A key core should have refused, or one the helper cannot find: the default comes back.
    expect(annotateShortcut({ "annotation.start": "Control+Alt+Meta+F5" })).toBe(
      "Control+Alt+Mod+A",
    );
    expect(annotateShortcut({ "annotation.start": "Control+Alt+Meta+V" })).toBe(
      "Control+Alt+Mod+A",
    );
  });
});
