import type { SandboxApi } from "./api";
import { SandboxClient } from "./client";
import { AGENT_IMAGE_ENV, type AgentImage, agentImage, configuredAgentImage } from "./image";
import { type VercelSandboxOptions, vercelSandboxApi } from "./vercel";

export type PlatformEnv = Record<string, string | undefined>;

/** What the dashboard may hold: the raw sandbox API, to build its read-only Lens from. */
export interface DashboardPlatform {
  sandboxApi(): Promise<SandboxApi>;
}

export interface Platform extends DashboardPlatform {
  sandboxes(): Promise<SandboxClient>;
  image: AgentImage;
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

const TOKEN_ENV = ["VERCEL_TOKEN", "VERCEL_TEAM_ID", "VERCEL_PROJECT_ID"] as const;

/** A deployment signs in with its own OIDC token, which the SDK finds and refreshes. Anywhere else needs an access token. */
const signsInByItself = (env: PlatformEnv) => !env.VERCEL_TOKEN && Boolean(env.VERCEL || env.VERCEL_OIDC_TOKEN);

function requireEnv(env: PlatformEnv, who: string, alsoNeeds: readonly string[]): void {
  const missing = [...alsoNeeds, ...(signsInByItself(env) ? [] : TOKEN_ENV)].filter((name) => !env[name]);
  if (missing.length > 0) throw new Error(`${who} needs ${missing.join(", ")} in its environment`);
}

const sandboxApiOf = (env: PlatformEnv) =>
  lazily(async () => {
    const credentials: VercelSandboxOptions["credentials"] = signsInByItself(env) ? {} : { token: env.VERCEL_TOKEN!, teamId: env.VERCEL_TEAM_ID!, projectId: env.VERCEL_PROJECT_ID! };
    return vercelSandboxApi({ sdk: await import("@vercel/sandbox"), credentials, image: configuredAgentImage(env)?.image ?? null });
  });

/**
 * The platform's sandboxes and public URL. It throws at once when `env` lacks a value the platform needs or one of
 * `alsoNeeds`, naming each, and connects to nothing until a method is called.
 */
export function connectPlatform(env: PlatformEnv, who: string, alsoNeeds: readonly string[] = []): Platform {
  requireEnv(env, who, [...alsoNeeds, AGENT_IMAGE_ENV]);
  const sandboxApi = sandboxApiOf(env);
  return {
    sandboxApi,
    sandboxes: lazily(async () => new SandboxClient(await sandboxApi())),
    image: agentImage(env),
    publicUrl: async () => {
      if (!env.BETTER_AUTH_URL) throw new Error(`${who} needs BETTER_AUTH_URL in its environment`);
      return env.BETTER_AUTH_URL;
    },
  };
}

export function connectDashboardPlatform(env: PlatformEnv, who: string): DashboardPlatform {
  requireEnv(env, who, []);
  return { sandboxApi: sandboxApiOf(env) };
}
