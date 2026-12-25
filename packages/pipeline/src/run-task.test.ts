import { done, isTaskName, oneSlice, resumeIn } from "@factory/core";
import { expect, test } from "@factory/testing/test";
import { attemptOf, RUNNABLE_TASKS, runTaskSlice, sliceFrom, type TaskSlice, withAttempts } from "./run-task";
import { fakeTasks } from "./turn/run-turn-harness";

const at = (task: string, args: unknown[] = [], attempt = 1): TaskSlice => ({ task, args, run: { runId: "wrun_1", attempt }, slice: oneSlice, tasks: fakeTasks(), driverDist: "/nowhere", env: {} });

test("a task needing no service runs in one slice", async () => {
  expect(await runTaskSlice(at("ping"))).toMatchObject({ kind: "done", value: { ok: true } });
});

test.each(["nope", "constructor", "__proto__", ""])("a task the factory does not have (%p) is refused by name, not run", async (task) => {
  await expect(runTaskSlice(at(task))).rejects.toThrow(`the factory has no task ${JSON.stringify(task)}`);
});

test("the tasks an operator may run include every production task and the smoke tasks, and nothing of the old base builds", () => {
  expect(RUNNABLE_TASKS.filter(isTaskName).sort()).toEqual(
    ["advanceJob", "buildWarmSnapshot", "configureWebhook", "connectLinear", "connectLogin", "connectSlack", "ingestSource", "openPr", "pollSources", "reconcile", "retention", "runChecks", "runCommand", "runTurn", "slackSync", "syncRepo"].sort(),
  );
  expect(RUNNABLE_TASKS).toContain("smokeTurn");
  expect(RUNNABLE_TASKS).not.toContain("buildBaseSnapshot");
});

test("a task gets its two arguments, and a slice that is not over is passed on as it is", async () => {
  const tasks = { echo: async (_at: TaskSlice, input: unknown, ops: unknown) => done({ input, ops }), waits: async () => resumeIn(5_000) };
  expect(await sliceFrom(tasks, "the test", at("echo", [{ a: 1 }, { crashAt: "x" }]))).toEqual(done({ input: { a: 1 }, ops: { crashAt: "x" } }));
  expect(await sliceFrom(tasks, "the test", at("waits"))).toEqual(resumeIn(5_000));
});

test("a turn's result counts the attempts it took; a pause does not", () => {
  expect(withAttempts(done({ outcome: "done" }), { runId: "wrun_1", attempt: 3 })).toEqual(done({ outcome: "done", attempts: 3 }));
  expect(withAttempts(resumeIn(0), { runId: "wrun_1", attempt: 3 })).toEqual(resumeIn(0));
});

test("the last attempt of a task knows that it is the last", () => {
  expect(attemptOf("runTurn", { runId: "wrun_1", attempt: 1 })).toEqual({ runId: "wrun_1", last: false });
  expect(attemptOf("runTurn", { runId: "wrun_1", attempt: 99 })).toEqual({ runId: "wrun_1", last: true });
});
