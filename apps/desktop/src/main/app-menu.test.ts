import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it, vi } from "vitest";
import { applicationMenu } from "./app-menu";

/** The labels of every item, separators aside; null where Electron's English one would show. */
function labels(items: readonly MenuItemConstructorOptions[]): (string | null)[] {
  return items
    .filter((item) => item.type !== "separator")
    .flatMap((item) => [
      item.label ?? null,
      ...(Array.isArray(item.submenu) ? labels(item.submenu) : []),
    ]);
}

describe("applicationMenu", () => {
  const menu = (locale: "fr" | "en") =>
    labels(
      applicationMenu(locale, {
        edit: vi.fn(),
        settings: vi.fn(),
        settingsAccelerator: "CommandOrControl+,",
        feedback: vi.fn(),
        development: false,
      }),
    );

  it("says every item in the language given", () => {
    const fr = menu("fr");
    const en = menu("en");
    expect(fr).not.toContain(null);
    expect(en).not.toContain(null);
    // Only the app's name is the same in both.
    expect(fr.filter((label, index) => label === en[index])).toEqual(["Sondine"]);
  });

  it("has the View menu in development only", () => {
    expect(menu("en")).not.toContain("View");
    expect(
      labels(
        applicationMenu("en", {
          edit: vi.fn(),
          settings: vi.fn(),
          settingsAccelerator: "CommandOrControl+,",
          feedback: vi.fn(),
          development: true,
        }),
      ),
    ).toContain("View");
  });

  it("opens the settings with ⌘, from the app's menu", () => {
    const settings = vi.fn();
    const [appItem] = applicationMenu("en", {
      edit: vi.fn(),
      settings,
      settingsAccelerator: "CommandOrControl+,",
      feedback: vi.fn(),
      development: false,
    });
    const items = Array.isArray(appItem?.submenu) ? appItem.submenu : [];
    const item = items.find((entry) => entry.accelerator === "CommandOrControl+,");
    expect(item?.label).toBe("Settings…");
    expect(item?.click).toBe(settings);
  });

  it("opens Gleap's form from the Help menu, and only from there", () => {
    const feedback = vi.fn();
    const items = applicationMenu("fr", {
      edit: vi.fn(),
      settings: vi.fn(),
      settingsAccelerator: "CommandOrControl+,",
      feedback,
      development: false,
    });
    const help = items.find((item) => item.role === "help");
    const entries = Array.isArray(help?.submenu) ? help.submenu : [];
    expect(entries.map((entry) => entry.label)).toEqual(["Signaler un problème…"]);
    expect(entries[0]?.click).toBe(feedback);
  });
});
