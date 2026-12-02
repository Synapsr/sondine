import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A window out of sight stops its endless animations (`data-still`): the
// Cloud's bar with the chat's shimmer and the live dot.

const css = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");

describe("styles.css", () => {
  it("pauses the endless animations while the window is still", () => {
    const still = [
      ...css.matchAll(/((?::root\[data-still\][^{]*,?\s*)+)\{\s*animation-play-state: paused;/g),
    ]
      .map((match) => match[1] ?? "")
      .join(" ");
    for (const name of [
      ".chat-shimmer",
      ".chat-thinking > span",
      ".live-dot::after",
      ".cloud-bar",
    ]) {
      expect(still).toContain(name);
    }
  });
});
