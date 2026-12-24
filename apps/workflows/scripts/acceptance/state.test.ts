import { describe, expect, test } from "@factory/testing/test";
import { JOB } from "./fixtures.test-support";
import type { Scenario } from "./model";
import { decodeState, encodeState, parkDecision, remainingBudget, type RunState, STEP_BUDGET_FLOOR_MS, stepsHash } from "./state";

const steps: Scenario["steps"] = [
  { do: "start", as: "a", prompt: "p" },
  { do: "park", for: "24h" },
];
const SCENARIOS: Record<string, Scenario> = { waits: { gate: "live", summary: "", steps } };
const STATE: RunState = { v: 1, scenario: "waits", stepsHash: stepsHash(steps), next: 2, bindings: { a: JOB }, resumeAt: 86_400_000, dispatched: {}, pendingAnswer: null };

describe("run state", () => {
  test("survives a round trip through its file text", () => {
    expect(decodeState(encodeState(STATE), SCENARIOS)).toEqual({ state: STATE, scenario: SCENARIOS.waits as Scenario });
  });

  test("reads a file saved before dispatched runs and pending answers were kept", () => {
    const { dispatched: _d, pendingAnswer: _p, ...older } = STATE;
    expect(decodeState(JSON.stringify(older), SCENARIOS)).toEqual({ state: STATE, scenario: SCENARIOS.waits as Scenario });
  });

  test("refuses a scenario whose steps changed since the save", () => {
    const changed = { waits: { gate: "live", summary: "", steps: [...steps, { do: "answer", job: "a", option: 0 }] } } satisfies Record<string, Scenario>;
    expect(decodeState(encodeState(STATE), changed)).toEqual({ refused: "the steps of waits changed since the state was saved; start a new run" });
  });

  test("refuses another version, an unknown scenario, a bad job id and text that is not JSON", () => {
    expect(decodeState(encodeState({ ...STATE, v: 2 } as unknown as RunState), SCENARIOS)).toMatchObject({ refused: expect.stringMatching(/^the state file is malformed/) });
    expect(decodeState(encodeState({ ...STATE, scenario: "gone" }), SCENARIOS)).toEqual({ refused: "the state file names unknown scenario gone" });
    expect(decodeState(JSON.stringify({ ...STATE, bindings: { a: "nope" } }), SCENARIOS)).toMatchObject({ refused: expect.stringMatching(/^the state file is malformed/) });
    expect(decodeState("{", SCENARIOS)).toEqual({ refused: "the state file is not JSON" });
  });
});

describe("parkDecision", () => {
  test("sleeps only when the park and the steps after it fit before the run deadline", () => {
    expect(parkDecision(1_000, 5_000, 6_000, 1_000)).toEqual({ kind: "sleep", ms: 4_000 });
    expect(parkDecision(1_000, 5_000, 6_000, 1_001)).toEqual({ kind: "park", resumeAt: 5_000 });
    expect(parkDecision(9_000, 5_000, 20_000, 1_000)).toEqual({ kind: "sleep", ms: 0 });
  });

  test("the budget after a park is the sum of the steps' windows, never under the floor", () => {
    const after: Scenario["steps"] = [
      { do: "park", for: "24h" },
      { do: "answer", job: "a", text: "alpha" },
      { do: "expect", job: "a", that: [{ kind: "resumed" }], within: "30m" },
      { do: "expect", job: "a", that: [{ kind: "merged" }], within: "90m" },
      { do: "expect", job: "a", that: [{ kind: "noDuplicates" }] },
    ];
    expect(remainingBudget(after, 1)).toBe(120 * 60_000);
    expect(remainingBudget(after, 4)).toBe(STEP_BUDGET_FLOOR_MS);
  });
});
