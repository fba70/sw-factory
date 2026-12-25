import { SandboxId } from "@factory/core";
import type { RunControl, SandboxClient } from "@factory/sandbox";

export interface Faults {
  cancelRun(runId: string): Promise<void>;
  restartWeb(): Promise<void>;
  terminateSandbox(sandboxId: string): Promise<void>;
  runAttempts(runId: string): Promise<number>;
  runStatus(runId: string): Promise<string>;
  sandboxStatus(sandboxId: string): Promise<string>;
}

export interface PlatformFaultsDeps {
  runs: RunControl;
  sandboxes: () => Promise<SandboxClient>;
  restartWeb: () => Promise<void>;
}

const runFaults = (runs: RunControl) => ({
  cancelRun: (runId: string) => runs.cancelTaskRun(runId),
  runAttempts: async (runId: string) => (await runs.getTaskRun(runId)).attempts.length,
  runStatus: async (runId: string) => (await runs.getTaskRun(runId)).status,
});

export const platformFaults = ({ runs, sandboxes, restartWeb }: PlatformFaultsDeps): Faults => ({
  ...runFaults(runs),
  restartWeb,
  terminateSandbox: async (sandboxId) => (await sandboxes()).terminate(SandboxId.parse(sandboxId)),
  sandboxStatus: async (sandboxId) => (await (await sandboxes()).get(SandboxId.parse(sandboxId))).status,
});

const notLocal = (what: string) => () => Promise.reject(new Error(`${what} needs a live run; the local factory has no deployed services or sandboxes to hit`));

/** The local workflow server answers run reads and cancels; the dashboard and the sandboxes are not deployed there. */
export const localFaults = (runs: RunControl): Faults => ({
  ...runFaults(runs),
  restartWeb: notLocal("restartWeb"),
  terminateSandbox: notLocal("terminateSandbox"),
  sandboxStatus: notLocal("sandboxStatus"),
});
