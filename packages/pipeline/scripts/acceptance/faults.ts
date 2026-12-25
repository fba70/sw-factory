import { SandboxId } from "@factory/core";
import type { Operator, RunControl } from "@factory/sandbox";
import { z } from "zod";

export interface Faults {
  cancelRun(runId: string): Promise<"canceled" | "over" | "not_found">;
  terminateSandbox(sandboxId: string): Promise<void>;
  runAttempts(runId: string): Promise<number>;
  runStatus(runId: string): Promise<string>;
  sandboxStatus(sandboxId: string): Promise<string>;
}

/** What `runTurn` says of its own attempts once it is over. A run still at work has said nothing yet. */
const Attempts = z.looseObject({ attempts: z.number().int() });

const runFaults = (runs: RunControl) => ({
  cancelRun: (runId: string) => runs.cancelTaskRun(runId),
  runAttempts: async (runId: string) => Attempts.safeParse((await runs.getTaskRun(runId)).value).data?.attempts ?? 1,
  runStatus: async (runId: string) => (await runs.getTaskRun(runId)).status,
});

export const platformFaults = ({ runs, sandboxes }: Pick<Operator, "runs" | "sandboxes">): Faults => ({
  ...runFaults(runs),
  terminateSandbox: async (sandboxId) => (await sandboxes()).terminate(SandboxId.parse(sandboxId)),
  sandboxStatus: async (sandboxId) => (await (await sandboxes()).get(SandboxId.parse(sandboxId))).status,
});

const notLocal = (what: string) => () => Promise.reject(new Error(`${what} needs a live run; the local factory's sandboxes are directories on this machine`));

/** The local factory answers run reads and cancels, but it has no sandboxes on the platform. */
export const localFaults = ({ runs }: Pick<Operator, "runs">): Faults => ({
  ...runFaults(runs),
  terminateSandbox: notLocal("terminateSandbox"),
  sandboxStatus: notLocal("sandboxStatus"),
});
