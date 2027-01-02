import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { PersonBusy, personBusyLayer } from "./person-busy";

const make = () => Effect.runSync(Effect.provide(Effect.service(PersonBusy), personBusyLayer));

describe("what the person is doing now (ADR 067)", () => {
  it("says a call before a dictation, and neither when nothing goes on", () => {
    const busy = make();
    let calling = false;
    let dictating = false;
    busy.register("call", () => calling);
    busy.register("dictation", () => dictating);
    expect(busy.now()).toBeNull();
    dictating = true;
    expect(busy.now()).toBe("dictation");
    calling = true;
    expect(busy.now()).toBe("call");
    expect(busy.dictating()).toBe(true);
  });

  it("takes a probe that throws for nothing going on", () => {
    const busy = make();
    busy.register("call", () => {
      throw new Error("closed");
    });
    expect(busy.now()).toBeNull();
  });
});
