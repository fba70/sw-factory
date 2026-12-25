import { describe, expect, test } from "@factory/testing/test";
import { HARNESSES } from "./harness";
import { modelCostUsd, pricedModelOf } from "./llm";

const M = 1_000_000;

describe("the price table", () => {
  test("a model is priced under every name an agent gives it; anything else is not", () => {
    expect(pricedModelOf("claude-opus-5-5")).toBe("claude-opus-5-5");
    expect(pricedModelOf("claude-haiku-4-5-20251001")).toBe("claude-haiku-4-5");
    expect(pricedModelOf("claude-opus-5-5[1m]")).toBe("claude-opus-5-5");
    expect(pricedModelOf("openai/gpt-6.2-sol")).toBe("gpt-6.2-sol");
    expect(pricedModelOf("claude-opus-5-5-fast")).toBeNull();
    expect(pricedModelOf("gpt-5")).toBeNull();
    expect(pricedModelOf("toString")).toBeNull();
  });

  test("every model a person can pick has a price", () => {
    for (const { models } of Object.values(HARNESSES)) for (const { id } of models) expect(pricedModelOf(id), id).toBe(id);
  });
});

describe("cost", () => {
  test("input, output, cache reads and cache writes each bill at their own rate", () => {
    expect(modelCostUsd([{ model: "openai/gpt-6.2-sol", tokens: { input: M, output: M, cacheRead: M, cacheWrite: M } }])).toBe(14.6);
  });

  test("the models of one turn add up", () => {
    const tokens = { input: 0, output: M, cacheRead: 0, cacheWrite: 0 };
    expect(modelCostUsd([{ model: "claude-opus-5-5", tokens }, { model: "claude-haiku-5-5", tokens }])).toBe(20.5);
  });

  test("it agrees with the cost Claude Code reported for the recorded turn", () => {
    expect(modelCostUsd([{ model: "claude-haiku-5-5", tokens: { input: 1_375, output: 969, cacheRead: 91_043, cacheWrite: 5_657 } }])).toBeCloseTo(0.00223955, 8);
  });

  test("a model with no price leaves the whole turn without one", () => {
    const tokens = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
    expect(modelCostUsd([{ model: "gpt-6.2-sol", tokens }, { model: "gpt-99", tokens }])).toBeNull();
    expect(modelCostUsd([])).toBeNull();
  });
});
