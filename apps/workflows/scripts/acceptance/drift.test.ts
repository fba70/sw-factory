import { expect, test } from "@factory/testing/test";
import { SmokeCommandInput } from "../../src/ops/smoke-command";
import { QuestionId } from "@factory/core";
import { AnswerInput, ControlOpsInput } from "../../src/ops/question";
import { SmokeInput } from "../../src/ops/smoke";
import { SmokeRetryInput } from "../../src/ops/smoke-retry";
import { SmokeTakeoverInput } from "../../src/ops/smoke-takeover";
import { JOB } from "./fixtures.test-support";
import type { Scenario, Step } from "./model";
import { inputs } from "./runner";
import { SCENARIO_NAMES, SCENARIOS } from "./scenarios";

const REPO = "ski043/marshal-factory-demo";
const QUESTION = QuestionId.parse("q:turn_1:0");
const REQUEST = "5b0c3f4e-8d7a-4f1e-9c2b-6a3d1e0f7b8c";

type OpsStep = Exclude<Step, { do: "expect" | "park" | "fault" | "audit" }>;
const isOpsStep = (s: Step): s is OpsStep => s.do !== "expect" && s.do !== "park" && s.do !== "fault" && s.do !== "audit";

function parseStep(step: OpsStep) {
  switch (step.do) {
    case "start":
      return SmokeInput.safeParse(inputs.start(step, REPO));
    case "control":
      return ControlOpsInput.safeParse(inputs.control(step, JOB));
    case "takeover":
      return SmokeTakeoverInput.safeParse(inputs.takeover(step, JOB));
    case "command":
      return SmokeCommandInput.safeParse(inputs.command(step, JOB));
    case "answer":
      return AnswerInput.safeParse(inputs.answer(step, JOB, QUESTION, REQUEST));
    case "retry":
      return SmokeRetryInput.safeParse(inputs.retry(step, JOB));
  }
}

test.each(SCENARIO_NAMES)("every ops call in %s parses through the task's real input schema", (name) => {
  const steps = ((SCENARIOS[name] as Scenario).steps as readonly Step[]).filter(isOpsStep);
  expect(steps.length).toBeGreaterThan(0);
  for (const step of steps) expect(parseStep(step).error).toBeUndefined();
});

test("smokeAnswer takes an option, a text, or both, and keeps both", () => {
  expect(AnswerInput.safeParse(inputs.answer({ do: "answer", job: "a", option: 0 }, JOB, QUESTION, REQUEST)).error).toBeUndefined();
  expect(AnswerInput.safeParse(inputs.answer({ do: "answer", job: "a", text: "alpha" }, JOB, QUESTION, REQUEST)).error).toBeUndefined();
  expect(AnswerInput.safeParse(inputs.answer({ do: "answer", job: "a", option: 1, text: "beta" }, JOB, QUESTION, REQUEST)).data).toMatchObject({ option: 1, text: "beta" });
});

/** The tasks' crashAt refinements throw from inside zod instead of returning false. */
const refused = (parse: () => { error?: unknown }) => {
  try {
    return parse().error !== undefined;
  } catch {
    return true;
  }
};

test("a crashAt reaches smokeTurn and smokeCommand intact, and a point the task would refuse fails the drift check", () => {
  expect(SmokeInput.safeParse(inputs.start({ do: "start", as: "a", prompt: "p", crashAt: "ingest-after-commit@seq5" }, REPO)).data).toMatchObject({ crashAt: "ingest-after-commit@seq5" });
  expect(SmokeCommandInput.safeParse(inputs.command({ do: "command", job: "a", text: "true", crashAt: "after-output-commit@seq1" }, JOB)).data).toMatchObject({ crashAt: "after-output-commit@seq1" });
  expect(refused(() => SmokeInput.safeParse(inputs.start({ do: "start", as: "a", prompt: "p", crashAt: "ingest-after-commit" }, REPO)))).toBe(true);
  expect(refused(() => SmokeCommandInput.safeParse(inputs.command({ do: "command", job: "a", text: "true", crashAt: "after-output-commit@seq0" }, JOB)))).toBe(true);
});
