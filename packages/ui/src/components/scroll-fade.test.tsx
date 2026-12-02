import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ScrollFade } from "./scroll-fade";

function attributesOf(markup: string): string {
  return markup.slice(0, markup.indexOf(">"));
}

describe("ScrollFade", () => {
  it("scrolls on its own, masked, with no fade before it is measured", () => {
    const root = attributesOf(renderToStaticMarkup(<ScrollFade>liste</ScrollFade>));
    expect(root).toContain('data-slot="scroll-fade"');
    expect(root).not.toMatch(/ data-fade-start=/);
    expect(root).not.toMatch(/ data-fade-end=/);
    for (const token of [
      "overflow-y-auto",
      "overscroll-contain",
      "data-fade-start:[--fade-start:var(--space-l)]",
      "data-fade-end:[--fade-end:var(--space-l)]",
      "[mask-image:",
    ]) {
      expect(root).toContain(token);
    }
  });

  it("merges className and forwards attributes", () => {
    const root = attributesOf(
      renderToStaticMarkup(
        <ScrollFade className="max-h-[10rem]" aria-label="Sections">
          liste
        </ScrollFade>,
      ),
    );
    expect(root).toContain("max-h-[10rem]");
    expect(root).toContain('aria-label="Sections"');
  });
});
