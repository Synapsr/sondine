import { describe, expect, it } from "vitest";
import { keptFilter } from "./dictations-follow";

// Hex chosen, then its last dictation deleted: the page must not stay
// filtered on an app its selector no longer offers (Codex's review of #75).

const hex = { bundleId: "anomaly.hex", name: "Hex" };
const sondine = { bundleId: "app.sondine", name: "Sondine" };

describe("the app filter", () => {
  it("keeps an app that still dictated something", () => {
    expect(keptFilter([hex, sondine], "anomaly.hex")).toBe("anomaly.hex");
  });

  it("goes back to all apps once the one chosen has nothing kept", () => {
    expect(keptFilter([sondine], "anomaly.hex")).toBe("all");
    expect(keptFilter([], "all")).toBe("all");
  });
});
