import { describe, expect, test } from "@factory/testing/test";
import { OpsError, opsClient, type RunTask } from "./ops";
import { JOB } from "./fixtures.test-support";

const scripted = (reply: Awaited<ReturnType<RunTask>>) => {
  const calls: { task: string; args: unknown[] }[] = [];
  const runTask: RunTask = async (task, args) => (calls.push({ task, args }), reply);
  return { calls, ops: opsClient(runTask, "factory-wf") };
};

describe("opsClient", () => {
  test("runs <slug>/<task> with the args and parses the first result", async () => {
    const { calls, ops } = scripted({ status: "succeeded", results: [{ job: JOB, attempt: 1, turn: "turn_abc", runId: "trn-1", extra: true }] });
    const out = await ops.run("smokeTurn", { prompt: "p", repo: "ski043/marshal-factory-demo" });
    expect(out).toMatchObject({ job: JOB, attempt: 1, turn: "turn_abc" });
    expect(calls).toEqual([{ task: "factory-wf/smokeTurn", args: [{ prompt: "p", repo: "ski043/marshal-factory-demo" }] }]);
  });

  test("a failed run throws an OpsError naming the task, status and error", async () => {
    const { ops } = scripted({ status: "failed", results: [], error: "The owner has not signed in yet" });
    const error = await ops.run("jobState", { job: JOB }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OpsError);
    expect((error as OpsError).message).toBe("jobState failed: The owner has not signed in yet");
  });

  test("a result of the wrong shape throws an OpsError naming the task", async () => {
    const { ops } = scripted({ status: "succeeded", results: [{ job: JOB, stage: "dreaming" }] });
    const error = await ops.run("jobState", { job: JOB }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OpsError);
    expect((error as OpsError).message).toStartWith("jobState malformed:");
  });
});
