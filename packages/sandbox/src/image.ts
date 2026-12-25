import { ProvisionHash } from "@factory/core";
import { createHash } from "node:crypto";

/** The agent image every sandbox starts from, and the hash that names it on the warm snapshots built on it. */
export interface AgentImage {
  image: string;
  hash: ProvisionHash;
}

export const AGENT_IMAGE_ENV = "FACTORY_SANDBOX_IMAGE";

/** Null when the environment names no image. */
export function configuredAgentImage(env: Record<string, string | undefined>): AgentImage | null {
  const image = env[AGENT_IMAGE_ENV];
  return image ? { image, hash: ProvisionHash.parse(createHash("sha256").update(image).digest("hex")) } : null;
}

export function agentImage(env: Record<string, string | undefined>): AgentImage {
  const configured = configuredAgentImage(env);
  if (!configured) throw new Error(`${AGENT_IMAGE_ENV} is not set, so no sandbox can start; set it to the agent image`);
  return configured;
}
