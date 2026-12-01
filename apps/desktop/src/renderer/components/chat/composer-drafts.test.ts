import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { draftKey, makeDrafts, useDraft } from "./composer-drafts";

const opus = { provider: "claude" as const, model: "opus", effort: "high" };

describe("the box's draft", () => {
  it("comes back, words and model, when the same discussion shows again after the overview", () => {
    const drafts = makeDrafts();
    const key = draftKey(3, { kind: "episode", episodeId: 42 });
    // Typed, a model picked; then the box leaves the screen for the overview.
    drafts.write(key, { text: "Et le devis ?", picked: opus });
    // Back on the same discussion: a new box reads it.
    expect(drafts.read(draftKey(3, null))).toEqual({ text: "Et le devis ?", picked: opus });
  });

  it("is what a box mounted again on that discussion starts from", () => {
    const drafts = makeDrafts();
    function Box({ discussionId }: { discussionId: number }) {
      const draft = useDraft(draftKey(discussionId, null), drafts);
      return createElement("p", null, `${draft.text}|${draft.picked?.model ?? "none"}`);
    }
    // What the box kept while it was on screen (its effect writes each change)…
    drafts.write(draftKey(3, null), { text: "Et le devis ?", picked: opus });
    // …is there when it comes back from the overview, and not on another discussion.
    expect(renderToStaticMarkup(createElement(Box, { discussionId: 3 }))).toBe(
      "<p>Et le devis ?|opus</p>",
    );
    expect(renderToStaticMarkup(createElement(Box, { discussionId: 4 }))).toBe("<p>|none</p>");
  });

  it("keeps each discussion's own, and a new discussion's per focus", () => {
    const drafts = makeDrafts();
    drafts.write(draftKey(3, null), { text: "trois", picked: null });
    drafts.write(draftKey(null, { kind: "episode", episodeId: 42 }), {
      text: "nouvelle",
      picked: null,
    });
    expect(drafts.read(draftKey(4, null))).toEqual({ text: "", picked: null });
    expect(drafts.read(draftKey(null, { kind: "episode", episodeId: 42 })).text).toBe("nouvelle");
    expect(drafts.read(draftKey(null, { kind: "episode", episodeId: 7 })).text).toBe("");
    expect(drafts.read(draftKey(null, null)).text).toBe("");
  });

  it("keeps nothing once sent", () => {
    const drafts = makeDrafts();
    const key = draftKey(3, null);
    drafts.write(key, { text: "Et le devis ?", picked: opus });
    drafts.write(key, { text: "", picked: null });
    expect(drafts.size()).toBe(0);
    expect(drafts.read(key)).toEqual({ text: "", picked: null });
  });
});
