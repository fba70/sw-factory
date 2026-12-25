import { JobId } from "@factory/core";
import { createHash } from "node:crypto";
import { z } from "zod";
import { parseDuration } from "./args";
import type { Scenario, Step } from "./model";

export const RunState = z.strictObject({
  v: z.literal(1),
  scenario: z.string(),
  stepsHash: z.string(),
  next: z.number().int().min(0),
  bindings: z.record(z.string(), JobId),
  resumeAt: z.number().int().nullable(),
  dispatched: z.record(z.string(), z.strictObject({ turn: z.string(), runId: z.string() })).default({}),
  pendingAnswer: z.strictObject({ step: z.number().int().min(0), questionId: z.string(), requestId: z.uuid() }).nullable().default(null),
});
export type RunState = z.infer<typeof RunState>;
export type PendingAnswer = NonNullable<RunState["pendingAnswer"]>;
export type Dispatched = RunState["dispatched"][string];

export const stepsHash = (steps: readonly Step[]) => createHash("sha256").update(JSON.stringify(steps)).digest("hex");

export const encodeState = (state: RunState) => `${JSON.stringify(state, null, 2)}\n`;

export function decodeState(text: string, scenarios: Readonly<Record<string, Scenario>>): { state: RunState; scenario: Scenario } | { refused: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { refused: "the state file is not JSON" };
  }
  const parsed = RunState.safeParse(raw);
  if (!parsed.success) return { refused: `the state file is malformed: ${z.prettifyError(parsed.error)}` };
  const state = parsed.data;
  const scenario = scenarios[state.scenario];
  if (!scenario) return { refused: `the state file names unknown scenario ${state.scenario}` };
  if (stepsHash(scenario.steps) !== state.stepsHash) return { refused: `the steps of ${state.scenario} changed since the state was saved; start a new run` };
  if (state.next > scenario.steps.length) return { refused: `the state file resumes at step ${state.next + 1}, but ${state.scenario} has ${scenario.steps.length} steps` };
  return { state, scenario };
}

export type ParkDecision = { kind: "sleep"; ms: number } | { kind: "park"; resumeAt: number };

export const STEP_BUDGET_FLOOR_MS = 5 * 60_000;

export const remainingBudget = (steps: readonly Step[], next: number) =>
  Math.max(STEP_BUDGET_FLOOR_MS, steps.slice(next).reduce((sum, s) => sum + (s.do === "expect" && s.within ? (parseDuration(s.within) ?? 0) : 0), 0));

export const parkDecision = (now: number, resumeAt: number, runDeadline: number, budgetMs: number): ParkDecision =>
  resumeAt + budgetMs <= runDeadline ? { kind: "sleep", ms: Math.max(0, resumeAt - now) } : { kind: "park", resumeAt };
