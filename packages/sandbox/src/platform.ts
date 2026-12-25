import { localWorkflowsRequested, SandboxGroupId, type TaskStarter } from "@factory/core";
import type { SandboxApi } from "./api";
import { SandboxClient } from "./client";
import { groupIdFormat, renderSandboxApi, resolveWorkspaceId } from "./render";
import { renderTasks, webServiceUrl, workflowSlug } from "./workflows";

export type PlatformEnv = Record<string, string | undefined>;

const PLATFORM_ENV = ["RENDER_API_KEY"] as const;

/** What the dashboard may hold: the raw sandbox API, to build its read-only Lens from, and the task starter. */
export interface DashboardPlatform {
  sandboxApi(): Promise<SandboxApi>;
  tasks(): Promise<TaskStarter>;
}

/** The group job sandboxes run in, as the environment names it. `invalid` is a value the platform could never have issued. */
export type ConfiguredGroup = SandboxGroupId | "default" | "invalid";

export interface Platform extends DashboardPlatform {
  sandboxes(): Promise<SandboxClient>;
  configuredGroup: ConfiguredGroup;
  groupId(): Promise<SandboxGroupId>;
  /** The dashboard's public URL. */
  publicUrl(): Promise<string>;
}

/** Runs `connect` at the first call and keeps its result; a failure is not kept, so the next call tries again. */
export function lazily<T>(connect: () => Promise<T>): () => Promise<T> {
  let connected: Promise<T> | undefined;
  return () => {
    if (!connected) {
      const pending = connect();
      connected = pending;
      pending.catch(() => {
        if (connected === pending) connected = undefined;
      });
    }
    return connected;
  };
}

function apiKeyFrom(env: PlatformEnv, who: string, alsoNeeds: readonly string[]): string {
  const missing = [...alsoNeeds, ...PLATFORM_ENV].filter((name) => !env[name]);
  if (missing.length > 0) throw new Error(`${who} needs ${missing.join(", ")} in its environment`);
  return env.RENDER_API_KEY as string;
}

const sandboxApiOf = (apiKey: string, env: PlatformEnv) => lazily(async () => renderSandboxApi(apiKey, await resolveWorkspaceId(apiKey, env.RENDER_WORKSPACE_ID)));
const tasksOf = (apiKey: string, env: PlatformEnv, localDev: boolean) => lazily(async () => renderTasks(apiKey, await workflowSlug(apiKey, env), { localDev }));

function configuredGroupIn(env: PlatformEnv): ConfiguredGroup {
  if (!env.RENDER_SANDBOX_GROUP_ID) return "default";
  const group = SandboxGroupId.safeParse(env.RENDER_SANDBOX_GROUP_ID);
  return group.success && groupIdFormat.test(group.data) ? group.data : "invalid";
}

/**
 * The platform's sandboxes, tasks and public URL. It throws at once when `env` lacks a value the platform needs or one of
 * `alsoNeeds`, naming each, and connects to nothing until a method is called.
 */
export function connectPlatform(env: PlatformEnv, who: string, alsoNeeds: readonly string[] = []): Platform {
  const apiKey = apiKeyFrom(env, who, alsoNeeds);
  const configuredGroup = configuredGroupIn(env);
  const sandboxApi = sandboxApiOf(apiKey, env);
  const sandboxes = lazily(async () => new SandboxClient(await sandboxApi()));
  return {
    sandboxApi,
    sandboxes,
    tasks: tasksOf(apiKey, env, false),
    configuredGroup,
    groupId: lazily(async () => {
      if (configuredGroup === "invalid") throw new Error("RENDER_SANDBOX_GROUP_ID is not a sandbox group id, expected sbg-…");
      return configuredGroup === "default" ? (await sandboxes()).defaultGroupId() : configuredGroup;
    }),
    publicUrl: lazily(() => webServiceUrl(apiKey, env)),
  };
}

/** The part of the platform the dashboard uses. Its tasks go to the local workflow server when the environment asks for one. */
export function connectDashboardPlatform(env: PlatformEnv, who: string): DashboardPlatform {
  const apiKey = apiKeyFrom(env, who, []);
  return { sandboxApi: sandboxApiOf(apiKey, env), tasks: tasksOf(apiKey, env, localWorkflowsRequested(env)) };
}

/** Starts tasks on the local workflow server, which checks no credential. */
export const localTasks = (env: PlatformEnv): TaskStarter => renderTasks("local-dev", env.FACTORY_WORKFLOW_SLUG ?? "local", { localDev: true });
