import { Render } from "@renderinc/sdk";
import { z } from "zod";
import type { SandboxClient } from "./client";
import { connectPlatform, type PlatformEnv } from "./platform";
import { workflowSlug } from "./workflows";

/** The task runs an operator reads and cancels by id. */
export interface RunControl {
  cancelTaskRun(runId: string): Promise<void>;
  getTaskRun(runId: string): Promise<{ attempts: readonly unknown[]; status: string }>;
}

export interface LocalOperator {
  /** Starts a task and waits for its result. */
  runTask(task: string, args: unknown[]): Promise<{ status: string; results?: unknown; error?: string }>;
  runs: RunControl;
}

/** What the acceptance kit does to a deployed factory, beyond what the factory does itself. */
export interface Operator extends LocalOperator {
  sandboxes(): Promise<SandboxClient>;
  restartWeb(): Promise<void>;
}

const Services = z.array(z.object({ service: z.object({ id: z.string(), name: z.string() }) }));

export async function restartWebService(apiKey: string, env: PlatformEnv, fetchFn: typeof fetch = fetch): Promise<void> {
  const headers = { authorization: `Bearer ${apiKey}`, accept: "application/json" };
  const name = env.FACTORY_WEB_NAME || "factory-web";
  const query = new URLSearchParams({ name, type: "web_service", limit: "100" });
  const listed = await fetchFn(`https://api.render.com/v1/services?${query}`, { headers });
  if (!listed.ok) throw new Error(`GET /v1/services returned ${listed.status}`);
  const found = Services.parse(await listed.json()).filter((entry) => entry.service.name === name);
  if (found.length !== 1 || !found[0]) throw new Error(`${found.length} web services are named ${name}; set FACTORY_WEB_NAME to the one to restart`);
  const { id } = found[0].service;
  const restarted = await fetchFn(`https://api.render.com/v1/services/${id}/restart`, { method: "POST", headers });
  if (!restarted.ok) throw new Error(`POST /v1/services/${id}/restart returned ${restarted.status}`);
}

const operatorOf = (runs: Render["workflows"], slug: string): LocalOperator => ({ runs, runTask: (task, args) => runs.runTask(`${slug}/${task}`, args) });

export async function connectOperator(env: PlatformEnv, who: string): Promise<Operator> {
  const { sandboxes } = connectPlatform(env, who);
  const apiKey = env.RENDER_API_KEY as string;
  const { workflows } = new Render({ token: apiKey, useLocalDev: false });
  return { ...operatorOf(workflows, await workflowSlug(apiKey, env)), sandboxes, restartWeb: () => restartWebService(apiKey, env) };
}

export function connectLocalOperator(env: PlatformEnv, who: string): LocalOperator {
  const localDevUrl = env.RENDER_LOCAL_DEV_URL;
  if (!localDevUrl) throw new Error(`${who} needs RENDER_LOCAL_DEV_URL; load .verify/current/env`);
  return operatorOf(new Render({ token: "local-dev", useLocalDev: true, localDevUrl }).workflows, "local");
}
