import type { ChatProvider } from "@sondine/api";
import { describe, expect, it } from "vitest";
import { initialChoice, modelVersion, withModel } from "./model-picker";

const model = (
  id: string,
  name: string,
  description: string | null,
  efforts: string[],
  isDefault = false,
  recommendation: "recommended" | "not-recommended" | null = null,
) => ({
  id,
  name,
  description,
  efforts,
  defaultEffort: efforts.at(-1) ?? null,
  isDefault,
  recommendation,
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
    model("haiku", "Haiku", "Haiku 5.5 · Fastest for quick answers", [], false, "not-recommended"),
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

describe("the model proposed first", () => {
  const withSonnet: ChatProvider = {
    ...provider,
    models: [
      ...provider.models,
      model(
        "sonnet",
        "Sonnet",
        "Sonnet 5.5 · Smart and fast",
        ["low", "high"],
        false,
        "recommended",
      ),
    ],
  };

  it("proposes the recommended model when the CLI offers it, else the CLI's default", () => {
    expect(initialChoice(withSonnet, null)).toEqual({
      provider: "claude",
      model: "sonnet",
      effort: "high",
    });
    expect(initialChoice(provider, null)?.model).toBe("opus");
  });

  it("never replaces a model the user chose", () => {
    const chosen = { provider: "claude" as const, model: "haiku", effort: null };
    expect(initialChoice(withSonnet, chosen)).toEqual(chosen);
  });
});
