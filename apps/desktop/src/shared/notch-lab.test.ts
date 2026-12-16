import { describe, expect, it } from "vitest";
import { LAB_SCENARIOS, LAB_START, labReduce, type LabState, type LabStep } from "./notch-lab";

const play = (steps: readonly LabStep[], from: LabState = LAB_START) =>
  steps.reduce((state, step) => labReduce(state, step, 1_000), from);

describe("the notch lab", () => {
  it("takes an answer back, and puts back the capture before", () => {
    const skipped = play([{ type: "start" }, { type: "toggle", on: false }]);
    expect(skipped).toMatchObject({
      offered: false,
      settings: { capture: "paused" },
      answer: { kind: "skip", before: "listening" },
    });
    expect(play([{ type: "toggle", on: true }], skipped)).toMatchObject({
      settings: { capture: "listening" },
      answer: null,
    });
    expect(play([{ type: "hang-up" }], skipped)).toMatchObject({
      call: null,
      settings: { capture: "listening" },
      card: { kind: "ended", restored: "listening" },
    });
  });

  it("drops the answer when the capture is set by hand", () => {
    const state = play([
      { type: "start" },
      { type: "toggle", on: false },
      { type: "set", settings: { capture: "listening", people: undefined } },
    ]);
    expect(state).toMatchObject({ answer: null, settings: { capture: "listening", people: 0 } });
  });

  it("annotates only a recorded call, keeps its start through a pause, and ends with the call", () => {
    const call = labReduce(LAB_START, { type: "start" }, 0);
    const filming = labReduce(call, { type: "annotate", state: "filming" }, 1_000);
    expect(filming.annotation).toEqual({ state: "filming", sinceMs: 1_000, pen: false });
    const paused = labReduce(filming, { type: "annotate", state: "paused" }, 5_000);
    expect(paused.annotation).toEqual({ state: "paused", sinceMs: 1_000, pen: false });
    // The pen films again.
    expect(labReduce(paused, { type: "annotation-pen", on: true }, 6_000).annotation).toEqual({
      state: "filming",
      sinceMs: 1_000,
      pen: true,
    });
    expect(labReduce(paused, { type: "annotation-discard" }, 6_000).annotation).toBeNull();
    expect(labReduce(paused, { type: "hang-up" }, 6_000).annotation).toBeNull();
    // Nothing recorded, no call: no helper, no annotation.
    const unrecorded = labReduce(call, { type: "set", settings: { recording: false } }, 0);
    expect(labReduce(unrecorded, { type: "annotate", state: "filming" }, 0).annotation).toBeNull();
    expect(labReduce(LAB_START, { type: "annotate", state: "filming" }, 0).annotation).toBeNull();
  });

  it("ends every scenario with something to see", () => {
    for (const [name, steps] of Object.entries(LAB_SCENARIOS)) {
      const state = play(steps.map(([, step]) => step));
      expect(state.call !== null || state.card !== null, name).toBe(true);
    }
  });
});
