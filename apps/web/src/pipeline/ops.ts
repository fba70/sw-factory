import type { RunStatus, TaskStarter } from "@factory/core";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { hasBearer } from "../bearer";

const StartInput = z.strictObject({ task: z.string().min(1).max(100), args: z.array(z.unknown()).max(10).default([]), key: z.string().min(1).max(300).optional() });

export interface OpsDeps {
  secret: string | undefined;
  isRunnable(task: string): Promise<boolean>;
  start(task: string, args: unknown[], key: string): Promise<{ runId: string }>;
  tasks: Pick<TaskStarter, "status" | "cancel">;
  outcome(runId: string): Promise<{ value: unknown } | { error: string }>;
}

const OVER: ReadonlySet<RunStatus> = new Set(["succeeded", "failed", "canceled"]);
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** The operator's door to the pipeline: acceptance runs start and follow tasks here. Without FACTORY_OPS_SECRET it does not exist. */
export async function handleOps(request: Request, deps: OpsDeps): Promise<Response> {
  if (!deps.secret) return new Response("Not found.", { status: 404 });
  if (!hasBearer(request.headers, deps.secret)) return new Response("The operator secret is wrong or missing.", { status: 401 });
  if (request.method === "POST") {
    const input = StartInput.safeParse(await request.json().catch(() => null));
    if (!input.success) return json({ error: z.prettifyError(input.error) }, 400);
    const { task, args, key } = input.data;
    if (!(await deps.isRunnable(task))) return json({ error: `no task is named ${task}` }, 400);
    return json(await deps.start(task, args, key ?? `ops:${task}:${randomUUID()}`));
  }
  const runId = new URL(request.url).searchParams.get("run");
  if (!runId) return json({ error: "name a run: ?run=<id>" }, 400);
  if (request.method === "DELETE") return json({ result: await deps.tasks.cancel(runId) });
  const status = await deps.tasks.status(runId);
  return json({ status, ...(OVER.has(status) ? await deps.outcome(runId) : {}) });
}
