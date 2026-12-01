import type { ChatProvider } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { initialChoice, modelVersion, withModel } from "./model-picker";

const model = (
  id: string,
  name: string,
  description: string | null,
  efforts: string[],
  isDefault = false,
) => ({
  id,
  name,
  description,
  efforts,
  defaultEffort: efforts.at(-1) ?? null,
  isDefault,
});

const provider: ChatProvider = {
  id: "claude",
  state: "ready",
  executable: "/A/claude",
  version: "2.1.400",
  home: null,
  account: null,
  models: [
    model("opus", "Opus", "Opus 5.5 · Best for everyday, complex tasks", ["low", "high"], true),
    model("haiku", "Haiku", "Haiku 5.5 · Fastest for quick answers", []),
    model("custom", "Custom", "A model of your own", ["medium"]),
  ],
  problem: null,
};

describe("the model and effort pickers", () => {
  it("shows a model's version apart from its name, without the CLI's English description", () => {
    expect(modelVersion(provider.models[0]!)).toBe("5.5");
    expect(modelVersion(provider.models[2]!)).toBeNull();
    expect(modelVersion({ name: "Opus", description: null })).toBeNull();
    expect(modelVersion({ name: "Opus", description: "Opus · fast" })).toBeNull();
  });

  it("keeps the effort across models that take it, else the new model's default", () => {
    const start = initialChoice(provider, null)!;
    expect(start).toEqual({ provider: "claude", model: "opus", effort: "high" });
    const low = { ...start, effort: "low" };
    expect(withModel(low, provider.models[1]!)).toEqual({ ...low, model: "haiku", effort: null });
    expect(withModel(low, provider.models[2]!)).toEqual({
      ...low,
      model: "custom",
      effort: "medium",
    });
    expect(withModel({ ...low, model: "custom" }, provider.models[0]!).effort).toBe("low");
  });
});
