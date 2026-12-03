import { describe, expect, it } from "vitest";
import { staleNotices } from "./stale-notices";

describe("the notifications removed at start", () => {
  it("removes the call offers an earlier run left, but the one going on", () => {
    expect(
      staleNotices(
        ["call-offer-call-1", "call-offer-call-2", "call-offer-card-x"],
        "call-offer-call-2",
      ),
    ).toEqual(["call-offer-call-1", "call-offer-card-x"]);
  });

  it("removes every « Votre journée » note 0.18 left, whatever goes on", () => {
    expect(
      staleNotices(["sondine-proactive-2026-12-02", "sondine-proactive-2026-12-03"], null),
    ).toEqual(["sondine-proactive-2026-12-02", "sondine-proactive-2026-12-03"]);
    expect(
      staleNotices(["sondine-proactive-2026-12-03", "call-offer-call-1"], "call-offer-call-1"),
    ).toEqual(["sondine-proactive-2026-12-03"]);
  });

  it("leaves any other notification alone", () => {
    expect(staleNotices(["update-ready", "something-else"], null)).toEqual([]);
  });
});
