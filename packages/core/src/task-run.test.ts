import { expect, test } from "@factory/testing/test";
import { RETRY, TASK_TIMEOUT_SECONDS } from "./dispatch";
import { afterSlice, done, FUNCTION_LIMIT_MS, resumeIn, SLICE_BUDGET_MS, SLICE_CALL_MS } from "./task-run";

const first = { attempt: 1, attemptStartedAt: 1_000 };

test("a slice's budget and the longest call it may start both fit in one function call, with a minute to spare", () => {
  expect(SLICE_BUDGET_MS + SLICE_CALL_MS + 60_000).toBeLessThanOrEqual(FUNCTION_LIMIT_MS);
});

test("a finished slice finishes the run with its value", () => {
  expect(afterSlice("runTurn", first, done({ ok: 1 }), 2_000)).toEqual({ kind: "finish", value: { ok: 1 } });
});

test("a slice that continues spends no attempt", () => {
  expect(afterSlice("runTurn", first, resumeIn(500), 2_000)).toEqual({ kind: "slice", next: first, afterMs: 500 });
});

test("a failed attempt waits and scales as the task's retry policy says, until none is left", () => {
  const { maxRetries, waitDurationMs, backoffScaling } = RETRY.runTurn;
  let at = first;
  for (let n = 1; n <= maxRetries; n++) {
    const after = afterSlice("runTurn", at, { kind: "failed", reason: "boom" }, 5_000);
    const afterMs = waitDurationMs * backoffScaling ** (n - 1);
    expect(after).toEqual({ kind: "slice", next: { attempt: n + 1, attemptStartedAt: 5_000 + afterMs }, afterMs });
    if (after.kind === "slice") at = after.next;
  }
  expect(afterSlice("runTurn", at, { kind: "failed", reason: "boom" }, 5_000)).toEqual({ kind: "fail", reason: "boom" });
});

test("an attempt past its task's time limit is a failed attempt", () => {
  const late = first.attemptStartedAt + TASK_TIMEOUT_SECONDS.connectLogin * 1_000;
  expect(afterSlice("connectLogin", first, resumeIn(0), late)).toEqual({ kind: "fail", reason: `the task ran longer than ${TASK_TIMEOUT_SECONDS.connectLogin} s` });
});

test("an operator's task, which has no policy, is never retried", () => {
  expect(afterSlice(null, first, { kind: "failed", reason: "no" }, 2_000)).toEqual({ kind: "fail", reason: "no" });
});
