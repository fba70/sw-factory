import { localWorkflowsRequested, SLICE_BUDGET_MS, type SliceResult } from "@factory/core";
import { driverDist } from "../driver-dist";

const REASON_MAX = 1_000;

/** One function call's share of a task. A failure is an answer, so the workflow can retry it as the task's policy says. */
export async function runSlice(task: string, args: unknown[], run: { runId: string; attempt: number }): Promise<SliceResult> {
  "use step";
  const endsAt = Date.now() + SLICE_BUDGET_MS;
  const { workflowTasks } = await import("./starter");
  const slice = { task, args, run, slice: { leftMs: () => Math.max(0, endsAt - Date.now()) }, tasks: workflowTasks, driverDist: driverDist(), env: process.env };
  try {
    if (localWorkflowsRequested(process.env)) {
      const { runLocalTaskSlice } = await import("@factory/pipeline/local");
      return await runLocalTaskSlice(slice);
    }
    const { runTaskSlice } = await import("@factory/pipeline");
    return await runTaskSlice(slice);
  } catch (error) {
    const reason = (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(0, REASON_MAX);
    console.error(JSON.stringify({ level: "error", component: "task", msg: "a slice failed", task, ...run, error: reason, stack: error instanceof Error ? error.stack : undefined }));
    return { kind: "failed", reason };
  }
}
runSlice.maxRetries = 0;
