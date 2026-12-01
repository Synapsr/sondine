import { afterEach, describe, expect, it, vi } from "vitest";
import { startWelcomeTransition } from "./welcome-transition";

function stubEnvironment({
  reduced = false,
  hidden = false,
  withViewTransition = true,
}: {
  reduced?: boolean;
  hidden?: boolean;
  withViewTransition?: boolean;
}) {
  const calls: { types: string[] | undefined }[] = [];
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: reduced }),
  });
  vi.stubGlobal("document", {
    hidden,
    ...(withViewTransition
      ? {
          startViewTransition: (options: { update: () => void; types?: string[] }) => {
            calls.push({ types: options.types });
            options.update();
            return { finished: Promise.resolve() };
          },
        }
      : {}),
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("startWelcomeTransition", () => {
  it("runs a directional view transition when motion is enabled and the window is visible", async () => {
    const calls = stubEnvironment({});
    let ran = 0;
    await startWelcomeTransition("forward", () => {
      ran += 1;
    });
    expect(ran).toBe(1);
    expect(calls).toEqual([{ types: ["step-forward"] }]);

    await startWelcomeTransition("back", () => {
      ran += 1;
    });
    expect(ran).toBe(2);
    expect(calls).toEqual([{ types: ["step-forward"] }, { types: ["step-back"] }]);
  });

  it("skips view transitions under prefers-reduced-motion: reduce", async () => {
    const calls = stubEnvironment({ reduced: true });
    let ran = 0;
    await startWelcomeTransition("forward", () => {
      ran += 1;
    });
    expect(ran).toBe(1);
    expect(calls).toEqual([]);
  });

  it("skips view transitions while the window is hidden", async () => {
    const calls = stubEnvironment({ hidden: true });
    let ran = 0;
    await startWelcomeTransition("forward", () => {
      ran += 1;
    });
    expect(ran).toBe(1);
    expect(calls).toEqual([]);
  });

  it("falls back cleanly when startViewTransition is unavailable", async () => {
    const calls = stubEnvironment({ withViewTransition: false });
    let ran = 0;
    await startWelcomeTransition("back", () => {
      ran += 1;
    });
    expect(ran).toBe(1);
    expect(calls).toEqual([]);
  });
});
