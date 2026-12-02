import { BACKUP_RENDERER_KEYS } from "@sondine/api";
import { THEME_STORAGE_KEY } from "@sondine/ui";
import { describe, expect, it } from "vitest";
import { LANGUAGE_KEY } from "../../i18n/language-storage";
import { SHORTCUTS_STORAGE_KEY } from "../../shortcuts/registry";

// A backup carries the window's own settings by the keys the window writes
// them under (ADR 048): read from their sources, not copied.

describe("the window's settings a backup carries", () => {
  it("are the keys the window writes", () => {
    expect([...BACKUP_RENDERER_KEYS].toSorted()).toEqual(
      [LANGUAGE_KEY, THEME_STORAGE_KEY, SHORTCUTS_STORAGE_KEY].toSorted(),
    );
  });
});
