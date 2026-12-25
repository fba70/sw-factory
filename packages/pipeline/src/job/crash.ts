export const JOB_CRASH_POINTS = ["after-dispatch", "after-revive-pr", "after-release", "after-cancel-run", "after-control-upload", "before-github-merge", "after-github-merge", "after-revert-created", "after-close-comment", "after-source-note", "after-source-mark"] as const;
export type JobCrashPoint = (typeof JOB_CRASH_POINTS)[number];

export type JobCrashHook = (point: JobCrashPoint) => void | Promise<void>;

export const noJobCrash: JobCrashHook = () => {};

export function jobCrashAt(spec: string): JobCrashHook {
  const point = JOB_CRASH_POINTS.find((p) => p === spec);
  if (!point) throw new Error(`crashAt ${JSON.stringify(spec)} must be one of ${JOB_CRASH_POINTS.join(", ")}`);
  return (at) => {
    if (at !== point) return;
    console.error(JSON.stringify({ level: "warn", msg: "crashAt: SIGKILL", point: at }));
    process.kill(process.pid, "SIGKILL");
  };
}

const CRASH = Symbol("job crash");

/**
 * A crash hook never returns in production (it SIGKILLs the process), so nothing may catch what one throws in a test: the
 * reactor neither fails the effect nor records reactor.failed for it, as a killed process would not.
 */
export const crashingHook = (hook: JobCrashHook): JobCrashHook => async (point) => {
  try {
    await hook(point);
  } catch (error) {
    if (typeof error === "object" && error !== null) Object.defineProperty(error, CRASH, { value: true });
    throw error;
  }
};

export const isCrash = (error: unknown): boolean => typeof error === "object" && error !== null && CRASH in error;
