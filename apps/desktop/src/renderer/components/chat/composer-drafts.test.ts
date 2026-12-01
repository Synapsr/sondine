import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { draftFor, draftKey, makeDrafts, useDraft } from "./composer-drafts";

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

  it("moving to another conversation with a new discussion open, takes that one's draft and never writes this one's words there", () => {
    const drafts = makeDrafts();
    const on42 = draftKey(null, { kind: "episode", episodeId: 42 });
    const on7 = draftKey(null, { kind: "episode", episodeId: 7 });
    const sonnet = { provider: "claude" as const, model: "sonnet", effort: "low" };
    drafts.write(on7, { text: "Pour la 7", picked: sonnet });
    // The box holds a draft typed on 42 when the screen moves to 7, the box still mounted.
    const held = { key: on42, text: "Pour la 42", picked: opus };
    drafts.write(on42, { text: held.text, picked: held.picked });
    const shown = draftFor(held, on7, drafts);
    expect(shown).toEqual({ key: on7, text: "Pour la 7", picked: sonnet });
    // What the box then writes under 7 is 7's own; 42's stays 42's.
    drafts.write(on7, { text: shown.text, picked: shown.picked });
    expect(drafts.read(on7)).toEqual({ text: "Pour la 7", picked: sonnet });
    expect(drafts.read(on42)).toEqual({ text: "Pour la 42", picked: opus });
    // On the same key the box keeps what it holds.
    expect(draftFor(held, on42, drafts)).toBe(held);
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
