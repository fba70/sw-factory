import type { OpsDeps } from "./ops";
import { runOutcome, startRun, workflowTasks } from "./starter";

export const opsDeps = (env: NodeJS.ProcessEnv): OpsDeps => ({
  secret: env.FACTORY_OPS_SECRET,
  isRunnable: async (task) => (await import("@factory/pipeline")).RUNNABLE_TASKS.some((name) => name === task),
  start: startRun,
  tasks: workflowTasks,
  outcome: runOutcome,
});
