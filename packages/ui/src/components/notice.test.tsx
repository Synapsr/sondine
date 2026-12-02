import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Notice } from "./notice";

describe("Notice", () => {
  it("announces an error, colors only its icon and keeps the words in the text color", () => {
    const markup = renderToStaticMarkup(<Notice>Something failed.</Notice>);
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('data-variant="error"');
    expect(markup).toContain("text-cte-text");
    expect(markup).toMatch(/data-slot="notice-icon" class="[^"]*text-error/);
    expect(markup).not.toMatch(/data-slot="notice-text" class="[^"]*text-error/);
  });

  it("is a status for a warning, with its action beside the words", () => {
    const markup = renderToStaticMarkup(
      <Notice variant="warning" action={<button type="button">Fix</button>}>
        Look at this.
      </Notice>,
    );
    expect(markup).toContain('role="status"');
    expect(markup).toContain('data-slot="notice-action"');
    expect(markup).toContain(">Fix</button>");
  });
});
