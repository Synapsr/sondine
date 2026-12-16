import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { overwriteGetLocale } from "../../paraglide/runtime.js";
import { PlayerContext } from "../player/player-provider";
import { Player, type PlayerAudio } from "../player/player-store";
import { AnnotationSpecimens } from "./annotation-specimens";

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
  it("shows its card, and its panel with keyframes, what was said and its marks", () => {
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
    expect(markup).toContain("Aller à l’image 1, à 0:03");
    expect(markup).toContain("Moi : Regardez ici, le total ne tombe pas juste.");
    // Nothing said around the second keyframe: nothing under it.
    expect(markup).toContain("Aller à l’image 2, à 0:31");
    expect(markup).toContain("Le film est gardé 7 jours");
    expect(markup).not.toContain("<video");
  });
});
