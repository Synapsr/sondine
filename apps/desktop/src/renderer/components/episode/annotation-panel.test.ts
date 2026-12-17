import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { overwriteGetLocale } from "../../paraglide/runtime.js";
import { PlayerContext } from "../player/player-provider";
import { Player, type PlayerAudio } from "../player/player-store";
import { AnnotationSpecimens } from "./annotation-specimens";
import { steppedKeyframe } from "./annotation-viewer";

// The card and the panel as the design system page shows them (ADR 065).

// The player's provider reaches core through the window's bridge, which Node has not.
vi.mock("../../core/orpc", () => ({ errorMessage: String, orpc: {} }));

class SilentAudio extends EventTarget implements PlayerAudio {
  src = "";
  currentTime = 0;
  paused = true;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  preservesPitch = false;
  play = () => Promise.resolve();
  pause = () => undefined;
  load = () => undefined;
  removeAttribute = () => undefined;
}

describe("an annotation in the conversation", () => {
  it("shows its card, and its panel with keyframes, what was said there and its marks", () => {
    overwriteGetLocale(() => "fr");
    const player = new Player(new SilentAudio(), {
      fetchPlan: () => Promise.reject(new Error("no plan in a test")),
      isGone: () => false,
    });
    const markup = renderToStaticMarkup(
      createElement(PlayerContext, { value: player }, createElement(AnnotationSpecimens)),
    );
    expect(markup).toContain("Ouvrir l’annotation de 12:40");
    // A call's annotation of two moments (ADR 065): counted, not timed.
    expect(markup).toContain("2 moments");
    expect(markup).toContain("Annotation · 2 moments · 2 marques");
    expect(markup).toContain("Aller à Cercle, à 0:02");
    expect(markup).toContain("Flèche");
    expect(markup).not.toContain("x 0.30");
    expect(markup).toContain("Ouvrir l’image 1, à 0:03");
    expect(markup).toContain("Moi : Regardez ici, le total ne tombe pas juste.");
    // Nothing said around the second keyframe: nothing under it.
    expect(markup).toContain("Ouvrir l’image 2, à 0:31");
    // Téo's fifth test: no « Ouvrir les images », no « Ce qui a été dit » section here.
    expect(markup).not.toContain("Ouvrir les images");
    expect(markup).not.toContain("Ce qui a été dit");
    expect(markup).toContain("Le film est gardé 7 jours");
    expect(markup).not.toContain("<video");
  });
});

describe("a keyframe opened large", () => {
  it("goes to the image before or after with the arrows, never past the ends", () => {
    expect(steppedKeyframe(0, 1, 3)).toBe(1);
    expect(steppedKeyframe(2, 1, 3)).toBe(2);
    expect(steppedKeyframe(0, -1, 3)).toBe(0);
    expect(steppedKeyframe(2, -1, 3)).toBe(1);
  });
});
