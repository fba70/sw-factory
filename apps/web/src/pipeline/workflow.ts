import { afterSlice, isTaskName, type RunProgress, type SliceResult } from "@factory/core";
import { getWorkflowMetadata, sleep } from "workflow";
import { runSlice } from "./slice";

/**
 * Every pipeline task is one run of this workflow: slice after slice until the task is done, each slice in a function
 * call of its own. The run counts the attempts, since the platform would retry a step and not know the task's policy.
 */
export async function factoryTask(task: string, args: unknown[]): Promise<unknown> {
  "use workflow";
  const { workflowRunId: runId } = getWorkflowMetadata();
  let at: RunProgress = { attempt: 1, attemptStartedAt: Date.now() };
  for (;;) {
    let end: SliceResult;
    try {
      end = await runSlice(task, args, { runId, attempt: at.attempt });
    } catch (error) {
      end = { kind: "failed", reason: `the function call ended early: ${String(error)}` };
    }
    const next = afterSlice(isTaskName(task) ? task : null, at, end, Date.now());
    if (next.kind === "finish") return next.value;
    if (next.kind === "fail") throw new Error(`${task} failed: ${next.reason}`);
    at = next.next;
    if (next.afterMs > 0) await sleep(next.afterMs);
  }
}
