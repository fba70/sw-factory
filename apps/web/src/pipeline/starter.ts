import type { RunStatus, TaskStarter } from "@factory/core";
import { getRun, start } from "workflow/api";
import { HookConflictError, RunExpiredError, WorkflowRunNotFoundError } from "workflow/errors";
import { factoryTask } from "./workflow";

/** How long a start key returns its first run. */
export const START_KEY_MS = 24 * 3_600_000;

const RUN_STATUS: Readonly<Record<string, RunStatus>> = { pending: "pending", running: "running", completed: "succeeded", failed: "failed", cancelled: "canceled" };
const OVER: ReadonlySet<RunStatus> = new Set(["succeeded", "failed", "canceled"]);

const isMissing = (error: unknown): boolean => WorkflowRunNotFoundError.is(error) || RunExpiredError.is(error);

/** A run the platform no longer has can never go on, so it reads as failed and whoever waits for it starts again. */
async function statusOfRun(runId: string): Promise<RunStatus | "not_found"> {
  try {
    return RUN_STATUS[await getRun(runId).status] ?? "unknown";
  } catch (error) {
    if (isMissing(error)) return "not_found";
    throw error;
  }
}

/** Starts any task by name; the operator's tasks have no entry in TaskName. */
export async function startRun(task: string, args: unknown[], key: string): Promise<{ runId: string }> {
  try {
    const run = await start(factoryTask, [task, args], { hook: { token: key, minRetention: START_KEY_MS } });
    return { runId: run.runId };
  } catch (error) {
    if (HookConflictError.is(error) && error.conflictingRunId) return { runId: error.conflictingRunId };
    throw error;
  }
}

/** The one place that starts pipeline runs. */
export const workflowTasks: TaskStarter = {
  start: startRun,
  async status(runId) {
    const status = await statusOfRun(runId);
    return status === "not_found" ? "failed" : status;
  },
  async cancel(runId) {
    const before = await statusOfRun(runId);
    if (before === "not_found") return "not_found";
    if (OVER.has(before)) return "over";
    try {
      await getRun(runId).cancel({ cancelReason: "stopped by the factory" });
      return "canceled";
    } catch (error) {
      const now = await statusOfRun(runId);
      if (now === "not_found") return "not_found";
      if (now === "canceled") return "canceled";
      if (OVER.has(now)) return "over";
      throw error;
    }
  },
};

/** What an ended run returned, or why it has no value. */
export async function runOutcome(runId: string): Promise<{ value: unknown } | { error: string }> {
  try {
    return { value: await getRun(runId).returnValue };
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    return { error: cause instanceof Error ? cause.message : String(cause) };
  }
}
