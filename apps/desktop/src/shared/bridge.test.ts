import { describe, expect, it } from "vitest";
import { NAVIGABLE_PATH, SETTINGS_PATH } from "./bridge";

describe("the pages main opens in the window already open", () => {
  it("lets through a conversation, a person and Settings (⌘,)", () => {
    for (const path of [SETTINGS_PATH, "/settings/general", "/episode/12", "/people/3"]) {
      expect(NAVIGABLE_PATH.test(path)).toBe(true);
    }
  });

  it("drops anything else", () => {
    for (const path of [
      "/",
      "/settings/",
      "/settings/../episode/1",
      "/episode/x",
      "//host/settings",
    ]) {
      expect(NAVIGABLE_PATH.test(path)).toBe(false);
    }
  });
});
