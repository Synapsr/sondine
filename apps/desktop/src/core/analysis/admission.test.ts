import { resolveWaitFor, WAIT_FOR_ALL, WAIT_FOR_IN_USE } from "@sondine/db";
import { describe, expect, it } from "vitest";
import {
  admit,
  admitCheap,
  SWAP_GROWTH_TOLERANCE_BYTES,
  SWAP_ROOM_MARGIN_BYTES,
  remainingMs,
  shouldCancel,
  stopsAfterRequest,
  type AdmissionInput,
  type Busy,
  type SystemSample,
} from "./admission";

const GB = 1024 ** 3;

const ok: SystemSample = {
  onBattery: false,
  thermalState: "nominal",
  idleSeconds: 300,
  locked: false,
  memoryPressure: "normal",
  swapUsedBytes: 1 * GB,
  swapRoomBytes: 80 * GB,
};

/** Before a cold load. */
const base: AdmissionInput = {
  sample: ok,
  requested: false,
  warm: false,
  loading: false,
  peakBytes: 17 * GB,
  swapBaselineBytes: null,
};

const cases: readonly [string, Partial<SystemSample>, Partial<AdmissionInput>, string[]][] = [
  ["everything fine", {}, {}, []],
  ["on battery", { onBattery: true }, {}, ["on-battery"]],
  ["power source unknown", { onBattery: null }, {}, ["on-battery"]],
  ["user request on battery", { onBattery: true }, { requested: true }, []],
  ["thermal fair", { thermalState: "fair" }, {}, []],
  ["thermal serious", { thermalState: "serious" }, {}, ["thermal"]],
  ["thermal unknown", { thermalState: null }, {}, ["thermal"]],
  [
    "user request still waits for heat",
    { thermalState: "critical" },
    { requested: true },
    ["thermal"],
  ],
  ["memory pressure warn before a cold load", { memoryPressure: "warn" }, {}, ["memory"]],
  ["user request loads at warn pressure", { memoryPressure: "warn" }, { requested: true }, []],
  [
    "user request still needs swap room",
    { memoryPressure: "warn", swapRoomBytes: 1024 ** 3 },
    { requested: true },
    ["memory"],
  ],
  ["memory pressure unknown", { memoryPressure: null }, {}, ["memory"]],
  ["user request under pressure", { memoryPressure: "critical" }, { requested: true }, ["memory"]],
  [
    "not enough disk for swap before a cold load",
    { swapRoomBytes: 17 * GB + SWAP_ROOM_MARGIN_BYTES - 1 },
    {},
    ["memory"],
  ],
  ["just enough disk for swap", { swapRoomBytes: 17 * GB + SWAP_ROOM_MARGIN_BYTES }, {}, []],
  ["swap room unknown", { swapRoomBytes: null }, {}, ["memory"]],
  ["warm engine ignores swap room", { swapRoomBytes: 1 * GB }, { warm: true }, []],
  // Between two jobs as during one: the engine's own weights hold pressure at warn.
  ["warm engine holds pressure at warn", { memoryPressure: "warn" }, { warm: true }, []],
  [
    "critical pressure with a warm engine",
    { memoryPressure: "critical" },
    { warm: true },
    ["memory"],
  ],
  ["pressure unknown with a warm engine", { memoryPressure: null }, { warm: true }, []],
  [
    "swap grew once the engine was loaded",
    { swapUsedBytes: 1 * GB + SWAP_GROWTH_TOLERANCE_BYTES + 1 },
    { warm: true, swapBaselineBytes: 1 * GB },
    ["swap"],
  ],
  [
    "swap growth within tolerance",
    { swapUsedBytes: 1 * GB + SWAP_GROWTH_TOLERANCE_BYTES },
    { warm: true, swapBaselineBytes: 1 * GB },
    [],
  ],
  ["swap grows while loading", { swapUsedBytes: 30 * GB }, { warm: true }, []],
  [
    "critical pressure while loading",
    { memoryPressure: "critical" },
    { warm: true, loading: true },
    [],
  ],
  [
    "heat while loading",
    { memoryPressure: "critical", thermalState: "serious" },
    { warm: true, loading: true },
    ["thermal"],
  ],
  [
    "a cold check never counts swap growth",
    { swapUsedBytes: 30 * GB },
    { swapBaselineBytes: 1 * GB },
    [],
  ],
  ["warm engine on battery", { onBattery: true }, { warm: true }, ["on-battery"]],
  ["warm engine while in use", { idleSeconds: 30 }, { warm: true }, ["not-idle"]],
  [
    "user request with a warm engine while in use",
    { idleSeconds: 0 },
    { warm: true, requested: true },
    [],
  ],
  ["in use", { idleSeconds: 30 }, {}, ["not-idle"]],
  ["idle unknown", { idleSeconds: null }, {}, ["not-idle"]],
  ["locked while in use counts as idle", { idleSeconds: 3, locked: true }, {}, []],
  ["user request while in use", { idleSeconds: 0 }, { requested: true }, []],
  [
    "everything wrong at once",
    { onBattery: true, thermalState: "critical", memoryPressure: "critical", idleSeconds: 0 },
    {},
    ["on-battery", "thermal", "memory", "not-idle"],
  ],
];

describe("admission", () => {
  it.each(cases)("%s", (_name, sample, input, reasons) => {
    const decision = admit({ ...base, ...input, sample: { ...ok, ...sample } });
    expect(decision.admitted ? [] : decision.reasons).toEqual(reasons);
  });

  it("checks power, heat and idle without reading memory first", () => {
    const sample = { ...ok, memoryPressure: null, swapRoomBytes: null, swapUsedBytes: null };
    expect(admitCheap({ sample, requested: false })).toEqual({ admitted: true });
    expect(admitCheap({ sample: { ...sample, idleSeconds: 1 }, requested: false })).toEqual({
      admitted: false,
      reasons: ["not-idle"],
    });
  });
});

describe("mid-job cancellation", () => {
  const refused = { admitted: false, reasons: ["not-idle"] } as const;

  it("estimates the time left from progress", () => {
    expect(remainingMs(null, 10_000)).toBeNull();
    expect(remainingMs(0, 10_000)).toBeNull();
    expect(remainingMs(0.5, 10_000)).toBe(10_000);
    expect(remainingMs(0.8, 400_000)).toBeCloseTo(100_000);
    expect(remainingMs(1, 10_000)).toBe(0);
  });

  it("lets a job with less than 60 s left finish", () => {
    expect(shouldCancel({ admitted: true }, null)).toBe(false);
    expect(shouldCancel(refused, null)).toBe(true);
    expect(shouldCancel(refused, 60_000)).toBe(true);
    expect(shouldCancel(refused, 59_999)).toBe(false);
  });
});

describe("resource regression", () => {
  it.each(["memory", "swap", "thermal"] as const)("cancels %s at every ETA", (reason) => {
    for (const remaining of [null, 0, 1, 59_999, 60_000, Number.NaN]) {
      expect(shouldCancel({ admitted: false, reasons: [reason] }, remaining)).toBe(true);
    }
  });
  it("does not mask memory with a simultaneous activity refusal", () => {
    expect(shouldCancel({ admitted: false, reasons: ["memory", "not-idle"] }, 1)).toBe(true);
  });
  it.each(["not-idle", "on-battery"] as const)("keeps finite finish grace for %s", (reason) => {
    const refused = { admitted: false, reasons: [reason] } as const;
    expect(shouldCancel(refused, 59_999)).toBe(false);
    expect(shouldCancel(refused, 60_000)).toBe(true);
    expect(shouldCancel(refused, null)).toBe(true);
    expect(shouldCancel(refused, Number.NaN)).toBe(true);
  });
});

describe("conditions the user turned off", () => {
  const busy: SystemSample = { ...ok, onBattery: true, idleSeconds: 0, memoryPressure: "warn" };

  it("lets automatic jobs start on battery, while the Mac is used, or at warn pressure", () => {
    expect(admit({ ...base, sample: busy }).admitted).toBe(false);
    expect(
      admit({ ...base, sample: busy, waitFor: { power: false, idle: false, memory: false } }),
    ).toEqual({ admitted: true });
    expect(
      admit({ ...base, sample: busy, waitFor: { power: false, idle: true, memory: false } }),
    ).toEqual({ admitted: false, reasons: ["not-idle"] });
    expect(
      admitCheap({
        sample: busy,
        requested: false,
        waitFor: { power: false, idle: false, memory: true },
      }),
    ).toEqual({ admitted: true });
  });

  it("never lets heat, critical memory or a full disk through", () => {
    const off = { power: false, idle: false, memory: false };
    expect(admit({ ...base, sample: { ...ok, thermalState: "serious" }, waitFor: off })).toEqual({
      admitted: false,
      reasons: ["thermal"],
    });
    expect(admit({ ...base, sample: { ...ok, memoryPressure: "critical" }, waitFor: off })).toEqual(
      {
        admitted: false,
        reasons: ["memory"],
      },
    );
    expect(admit({ ...base, sample: { ...ok, swapRoomBytes: 5 * GB }, waitFor: off })).toEqual({
      admitted: false,
      reasons: ["memory"],
    });
  });
});

describe("an engine run while the Mac is in use (DiCoW, ADR 067)", () => {
  /** DiCoW Q8_0 before a cold load, nothing chosen by the user. */
  const dicow: AdmissionInput = {
    ...base,
    peakBytes: 2.8e9,
    automaticStart: "in-use",
    waitFor: resolveWaitFor({}, WAIT_FOR_IN_USE),
  };
  /** Nemotron, as before: the engine says nothing, so it waits for idle. */
  const nemotron: AdmissionInput = { ...base, waitFor: resolveWaitFor({}, WAIT_FOR_ALL) };
  const used: Partial<SystemSample> = { idleSeconds: 0 };

  const table: readonly [string, AdmissionInput, Partial<SystemSample>, Busy, string[]][] = [
    ["DiCoW, on power, Mac in use", dicow, used, null, []],
    ["DiCoW, on power, idle", dicow, {}, null, []],
    ["DiCoW, on battery, Mac in use", dicow, { ...used, onBattery: true }, null, ["on-battery"]],
    ["DiCoW, on battery, idle", dicow, { onBattery: true }, null, ["on-battery"]],
    ["DiCoW, power unknown", dicow, { onBattery: null }, null, ["on-battery"]],
    ["DiCoW, normal pressure", dicow, used, null, []],
    ["DiCoW, warn pressure", dicow, { ...used, memoryPressure: "warn" }, null, []],
    ["DiCoW, critical pressure", dicow, { memoryPressure: "critical" }, null, ["memory"]],
    // As for a request: only a critical reading refuses.
    ["DiCoW, pressure unknown", dicow, { memoryPressure: null }, null, []],
    ["DiCoW, hot", dicow, { thermalState: "serious" }, null, ["thermal"]],
    [
      "DiCoW, no swap room",
      dicow,
      { swapRoomBytes: 2.8e9 + SWAP_ROOM_MARGIN_BYTES - 1 },
      null,
      ["memory"],
    ],
    ["DiCoW, during a call", dicow, used, "call", ["in-call"]],
    ["DiCoW, during a call, idle", dicow, {}, "call", ["in-call"]],
    ["DiCoW, during a dictation", dicow, used, "dictation", ["dictating"]],
    ["DiCoW, a call on battery", dicow, { onBattery: true }, "call", ["on-battery", "in-call"]],
    [
      "DiCoW, warm, a call begins",
      { ...dicow, warm: true, swapBaselineBytes: 1 * GB },
      used,
      "call",
      ["in-call"],
    ],
    [
      "DiCoW, requested during a call on battery",
      { ...dicow, requested: true },
      { onBattery: true },
      "call",
      [],
    ],
    [
      "DiCoW, the user asked to wait for idle",
      { ...dicow, waitFor: resolveWaitFor({ idle: true }, WAIT_FOR_IN_USE) },
      used,
      null,
      ["not-idle"],
    ],
    [
      "DiCoW, the user asked to wait for normal pressure",
      { ...dicow, waitFor: resolveWaitFor({ memory: true }, WAIT_FOR_IN_USE) },
      { memoryPressure: "warn" },
      null,
      ["memory"],
    ],
    [
      "DiCoW, the user let it run on battery",
      { ...dicow, waitFor: resolveWaitFor({ power: false }, WAIT_FOR_IN_USE) },
      { ...used, onBattery: true },
      null,
      [],
    ],
    ["Nemotron, on power, Mac in use", nemotron, used, null, ["not-idle"]],
    ["Nemotron, on power, idle", nemotron, {}, null, []],
    ["Nemotron, warn pressure", nemotron, { memoryPressure: "warn" }, null, ["memory"]],
    // Nemotron keeps its rule: a call is not one of its conditions.
    ["Nemotron, during a call, idle", nemotron, {}, "call", []],
    ["Nemotron, during a dictation, in use", nemotron, used, "dictation", ["not-idle"]],
  ];

  it.each(table)("%s", (_name, input, sample, busy, reasons) => {
    const decision = admit({ ...input, busy, sample: { ...ok, ...sample } });
    expect(decision.admitted ? [] : decision.reasons).toEqual(reasons);
  });

  it("refuses a call before reading memory", () => {
    const sample = { ...ok, idleSeconds: 0, memoryPressure: null, swapRoomBytes: null };
    expect(
      admitCheap({
        sample,
        requested: false,
        waitFor: resolveWaitFor({}, WAIT_FOR_IN_USE),
        automaticStart: "in-use",
        busy: "call",
      }),
    ).toEqual({ admitted: false, reasons: ["in-call"] });
  });

  it("lets the request under way finish when only a call or a dictation refuses", () => {
    for (const reasons of [["in-call"], ["dictating"], ["in-call", "dictating"]] as const) {
      const decision = { admitted: false, reasons } as const;
      expect(stopsAfterRequest(decision)).toBe(true);
      expect(shouldCancel(decision, null)).toBe(false);
    }
    // Anything else keeps its own terms.
    const hot = { admitted: false, reasons: ["thermal", "in-call"] } as const;
    expect(stopsAfterRequest(hot)).toBe(false);
    expect(shouldCancel(hot, 1)).toBe(true);
    const battery = { admitted: false, reasons: ["on-battery", "in-call"] } as const;
    expect(shouldCancel(battery, 59_999)).toBe(false);
    expect(shouldCancel(battery, null)).toBe(true);
    expect(stopsAfterRequest({ admitted: true })).toBe(false);
  });
});
