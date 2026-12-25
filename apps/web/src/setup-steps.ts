import { gatewayKeyOf, type SetupStep, setupChecklist } from "@factory/core";
import { loadSetupFacts } from "@factory/db";
import { configuredAgentImage } from "@factory/sandbox/image";
import { requirePrincipal } from "./principal";
import { db, sealingKey } from "./services";

export async function setupSteps(): Promise<SetupStep[]> {
  const me = await requirePrincipal();
  const deployment = { gatewayKey: gatewayKeyOf(process.env) !== null, agentImage: configuredAgentImage(process.env) !== null };
  return setupChecklist(await loadSetupFacts(db().db, sealingKey(), deployment, me.id));
}
