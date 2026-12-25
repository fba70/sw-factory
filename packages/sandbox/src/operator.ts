import type { RunStatus } from "@factory/core";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { SandboxClient } from "./client";
import { connectPlatform, lazily, type PlatformEnv } from "./platform";

/** The task runs an operator reads and cancels by id. */
export interface RunControl {
  cancelTaskRun(runId: string): Promise<"canceled" | "over" | "not_found">;
  getTaskRun(runId: string): Promise<TaskRunView>;
}

export interface TaskRunView {
  status: RunStatus;
  value?: unknown;
  error?: string | undefined;
}

/** What the acceptance kit does to a factory, deployed or local, beyond what the factory does itself. */
export interface Operator {
  /** Starts a task and waits for its result. */
  runTask(task: string, args: unknown[], key?: string): Promise<TaskRunView>;
  runs: RunControl;
  sandboxes(): Promise<SandboxClient>;
}

const Started = z.object({ runId: z.string() });
const View = z.object({ status: z.enum(["pending", "running", "succeeded", "failed", "canceled", "unknown"]), value: z.unknown().optional(), error: z.string().optional() });
const Cancelled = z.object({ result: z.enum(["canceled", "over", "not_found"]) });
const OVER: ReadonlySet<RunStatus> = new Set(["succeeded", "failed", "canceled"]);
const CALL_TIMEOUT_MS = 30_000;

/** Talks to the factory's ops route. The sandboxes connect on their own, at the first call. */
export function connectOperator(env: PlatformEnv, who: string, { fetchFn = fetch, pollMs = 3_000 }: { fetchFn?: typeof fetch; pollMs?: number } = {}): Operator {
  const missing = ["FACTORY_URL", "FACTORY_OPS_SECRET"].filter((name) => !env[name]);
  if (missing.length > 0) throw new Error(`${who} needs ${missing.join(", ")} in its environment`);
  const route = new URL("/api/ops/tasks", env.FACTORY_URL);
  const headers = { authorization: `Bearer ${env.FACTORY_OPS_SECRET}`, "content-type": "application/json" };

  async function call<T>(method: "GET" | "POST" | "DELETE", answer: z.ZodType<T>, { run, body }: { run?: string; body?: unknown }): Promise<T> {
    const url = new URL(route);
    if (run !== undefined) url.searchParams.set("run", run);
    const response = await fetchFn(url.href, { method, headers, signal: AbortSignal.timeout(CALL_TIMEOUT_MS), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.ok) throw Object.assign(new Error(`${method} ${url.pathname} returned ${response.status}: ${(await response.text()).slice(0, 500)}`), { statusCode: response.status });
    return answer.parse(await response.json());
  }

  const runs: RunControl = {
    cancelTaskRun: async (runId) => (await call("DELETE", Cancelled, { run: runId })).result,
    getTaskRun: (runId) => call("GET", View, { run: runId }),
  };
  return {
    runs,
    async runTask(task, args, key) {
      const { runId } = await call("POST", Started, { body: { task, args, ...(key === undefined ? {} : { key }) } });
      for (;;) {
        const run = await runs.getTaskRun(runId);
        if (OVER.has(run.status)) return run;
        await sleep(pollMs);
      }
    },
    sandboxes: lazily(async () => connectPlatform(env, who).sandboxes()),
  };
}
