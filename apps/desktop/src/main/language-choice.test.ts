import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appLanguageState, readLanguageChoice, writeLanguageChoice } from "./language-choice";

describe("the language choice main keeps", () => {
  const directories: string[] = [];
  const path = () => {
    const directory = mkdtempSync(join(tmpdir(), "sondine-language-"));
    directories.push(directory);
    return join(directory, "language.json");
  };
  afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
  });

  it("is none before the user chooses", () => {
    expect(readLanguageChoice(path())).toBeNull();
  });

  it("comes back as it was saved", () => {
    const file = path();
    writeLanguageChoice(file, "fr");
    expect(readLanguageChoice(file)).toBe("fr");
    writeLanguageChoice(file, "en");
    expect(readLanguageChoice(file)).toBe("en");
  });

  it("is forgotten when the window has none", () => {
    const file = path();
    writeLanguageChoice(file, "fr");
    writeLanguageChoice(file, null);
    expect(existsSync(file)).toBe(false);
    expect(readLanguageChoice(file)).toBeNull();
  });

  it("ignores a file it cannot read", () => {
    const file = path();
    writeFileSync(file, "not json");
    expect(readLanguageChoice(file)).toBeNull();
    writeFileSync(file, JSON.stringify({ chosen: "de" }));
    expect(readLanguageChoice(file)).toBeNull();
  });

  it("speaks the Mac's language until a window sends a choice, then keeps it", () => {
    const file = path();
    const state = appLanguageState(file, "fr");
    expect(state.current()).toBe("fr");
    expect(state.receive(null)).toBeNull();
    expect(state.receive("en")).toBe("en");
    expect(state.receive("en")).toBeNull();
    expect(appLanguageState(file, "fr").current()).toBe("en");
  });

  it("ignores what is not a choice", () => {
    const state = appLanguageState(path(), "en");
    expect(state.receive("de")).toBeNull();
    expect(state.receive(undefined)).toBeNull();
    expect(state.current()).toBe("en");
  });
});
