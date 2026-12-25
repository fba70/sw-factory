import type { TaskStarter } from "@factory/core";
import { runEnv } from "./run";

async function call<T>(method: "GET" | "POST" | "DELETE", { run, body }: { run?: string; body?: unknown }): Promise<T> {
  const env = runEnv();
  const response = await fetch(`${env.VERIFY_BASE_URL}/api/ops/tasks${run ? `?run=${run}` : ""}`, {
    method,
    headers: { authorization: `Bearer ${env.FACTORY_OPS_SECRET}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`${method} /api/ops/tasks returned ${response.status}: ${await response.text()}`);
  return (await response.json()) as T;
}

/** Starts and follows the run's pipeline tasks through the operator's route, as the deployed factory's operator does. */
export const runTasks: TaskStarter = {
  start: (task, args, key) => call("POST", { body: { task, args, key } }),
  status: async (runId) => (await call<{ status: Awaited<ReturnType<TaskStarter["status"]>> }>("GET", { run: runId })).status,
  cancel: async (runId) => (await call<{ result: Awaited<ReturnType<TaskStarter["cancel"]>> }>("DELETE", { run: runId })).result,
};
