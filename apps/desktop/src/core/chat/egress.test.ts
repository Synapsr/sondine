import { afterEach, describe, expect, it, vi } from "vitest";
import { noteRefusal } from "./egress";

// The proxy's refusals in the core's log (ADR 063): a fixed reason and a
// count, never what was asked (a host name can carry what was read).

afterEach(() => vi.restoreAllMocks());

describe("the proxy's refusals in the log", () => {
  it("writes a fixed reason and a count, never what was asked", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    noteRefusal("host");
    noteRefusal("host");
    noteRefusal("key");
    const lines = warn.mock.calls.map((call) => String(call[0]));
    expect(lines[0]).toContain('confine.refused {"reason":"host","count":1}');
    expect(lines[1]).toContain('confine.refused {"reason":"host","count":2}');
    expect(lines[2]).toContain('confine.refused {"reason":"key","count":1}');
  });
});
