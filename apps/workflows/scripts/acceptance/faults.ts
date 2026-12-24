import { SandboxId } from "@factory/core";
import type { SandboxClient } from "@factory/sandbox";
import { z } from "zod";

export interface Faults {
  cancelRun(runId: string): Promise<void>;
  restartWeb(): Promise<void>;
  terminateSandbox(sandboxId: string): Promise<void>;
  runAttempts(runId: string): Promise<number>;
  runStatus(runId: string): Promise<string>;
  sandboxStatus(sandboxId: string): Promise<string>;
}

export interface RunControl {
  cancelTaskRun(runId: string): Promise<void>;
  getTaskRun(runId: string): Promise<{ attempts: readonly unknown[]; status: string }>;
}

type Env = Record<string, string | undefined>;

export interface RenderFaultsDeps {
  apiKey: string;
  env: Env;
  runs: RunControl;
  sandboxes: () => Promise<SandboxClient>;
  fetchFn?: typeof fetch;
}

const Services = z.array(z.object({ service: z.object({ id: z.string(), name: z.string() }) }));

const runFaults = (runs: RunControl) => ({
  cancelRun: (runId: string) => runs.cancelTaskRun(runId),
  runAttempts: async (runId: string) => (await runs.getTaskRun(runId)).attempts.length,
  runStatus: async (runId: string) => (await runs.getTaskRun(runId)).status,
});

export function renderFaults({ apiKey, env, runs, sandboxes, fetchFn = fetch }: RenderFaultsDeps): Faults {
  const headers = { authorization: `Bearer ${apiKey}`, accept: "application/json" };

  async function webServiceId(): Promise<string> {
    const name = env.FACTORY_WEB_NAME || "factory-web";
    const query = new URLSearchParams({ name, type: "web_service", limit: "100" });
    const response = await fetchFn(`https://api.render.com/v1/services?${query}`, { headers });
    if (!response.ok) throw new Error(`GET /v1/services returned ${response.status}`);
    const found = Services.parse(await response.json()).filter((entry) => entry.service.name === name);
    if (found.length !== 1 || !found[0]) throw new Error(`${found.length} web services are named ${name}; set FACTORY_WEB_NAME to the one to restart`);
    return found[0].service.id;
  }

  return {
    ...runFaults(runs),
    async restartWeb() {
      const id = await webServiceId();
      const response = await fetchFn(`https://api.render.com/v1/services/${id}/restart`, { method: "POST", headers });
      if (!response.ok) throw new Error(`POST /v1/services/${id}/restart returned ${response.status}`);
    },
    terminateSandbox: async (sandboxId) => (await sandboxes()).terminate(SandboxId.parse(sandboxId)),
    sandboxStatus: async (sandboxId) => (await (await sandboxes()).get(SandboxId.parse(sandboxId))).status,
  };
}

const notLocal = (what: string) => () => Promise.reject(new Error(`${what} needs a live run; the local factory has no Render services or sandboxes to hit`));

/** The local Workflows server answers run reads and cancels; the dashboard and the sandboxes are not Render's there. */
export const localFaults = (runs: RunControl): Faults => ({
  ...runFaults(runs),
  restartWeb: notLocal("restartWeb"),
  terminateSandbox: notLocal("terminateSandbox"),
  sandboxStatus: notLocal("sandboxStatus"),
});
