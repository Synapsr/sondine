import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { markSeen, resetSeen } from "../lib/seen";
import { Hint, HintDemo, HintDemoStep } from "./hint";

const props = {
  id: "test.hint",
  label: "How it works",
  line: "One line.",
  title: "Title",
  done: "Got it",
} as const;

afterEach(() => resetSeen());

describe("Hint", () => {
  it("shows a small « i » named by its label until the help is understood", () => {
    const markup = renderToStaticMarkup(<Hint {...props}>after</Hint>);
    expect(markup).toContain('data-slot="hint-trigger"');
    expect(markup).toContain('aria-label="How it works"');
    expect(markup).not.toContain("after");
  });

  it("gives way to its children once understood, for good", () => {
    markSeen("test.hint");
    expect(renderToStaticMarkup(<Hint {...props}>after</Hint>)).toBe("after");
    expect(renderToStaticMarkup(<Hint {...props} />)).toBe("");
  });

  it("writes a custom trigger's words instead of an accessible name", () => {
    const markup = renderToStaticMarkup(<Hint {...props} trigger={<button type="button" />} />);
    expect(markup).toContain(">How it works</button>");
    expect(markup).not.toContain("aria-label");
  });
});

describe("HintDemo", () => {
  it("hides the demo from assistive tech and delays each step", () => {
    const markup = renderToStaticMarkup(
      <HintDemo>
        <HintDemoStep at={900}>part</HintDemoStep>
      </HintDemo>,
    );
    expect(markup).toContain('data-slot="hint-demo"');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain("demo-in");
    expect(markup).toContain("animation-delay:900ms");
  });
});
