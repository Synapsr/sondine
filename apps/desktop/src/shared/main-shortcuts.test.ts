import { describe, expect, it } from "vitest";
import { mainAccelerators, toAccelerator } from "./main-shortcuts";

describe("main's shortcuts", () => {
  it("spells a binding as Electron does", () => {
    expect(toAccelerator("Mod+,")).toBe("CommandOrControl+,");
    expect(toAccelerator("Control+Alt+Mod+V")).toBe("Control+Alt+CommandOrControl+V");
    expect(toAccelerator("Meta+Shift+k")).toBe("Command+Shift+K");
    expect(toAccelerator("Alt+ArrowLeft")).toBe("Alt+Left");
    expect(toAccelerator("Mod+F12")).toBe("CommandOrControl+F12");
  });

  it("refuses a binding without a key, or with two", () => {
    expect(toAccelerator("Mod+Shift")).toBeNull();
    expect(toAccelerator("Mod+K+J")).toBeNull();
  });

  it("keeps the defaults, takes the user's choice, and drops an unbound one", () => {
    expect(mainAccelerators({})).toEqual({
      settings: "CommandOrControl+,",
      paste: "Control+Alt+CommandOrControl+V",
      keep: "Control+Alt+CommandOrControl+K",
    });
    expect(mainAccelerators({ "settings.open": "Mod+;", "recent.keep": null })).toEqual({
      settings: "CommandOrControl+;",
      paste: "Control+Alt+CommandOrControl+V",
      keep: null,
    });
  });
});
