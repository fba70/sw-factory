import { RETRY, TASK_TIMEOUT_SECONDS, type TaskName } from "./dispatch";

/** The longest one function call may last on Vercel Pro. A task longer than this runs as many calls, one slice each. */
export const FUNCTION_LIMIT_MS = 800_000;
/** A slice starts no new wait after this. What it already started, at most SLICE_CALL_MS, still ends below the function limit. */
export const SLICE_BUDGET_MS = 5 * 60_000;
/** The longest single call into a sandbox a slice may wait for. */
export const SLICE_CALL_MS = 7 * 60_000;

/** `continue` ends a slice whose task has more to do: the next slice reads what is done from Postgres and the sandbox. */
export type SliceEnd<T> = { kind: "done"; value: T } | { kind: "continue"; afterMs: number };

export const done = <T>(value: T): SliceEnd<T> => ({ kind: "done", value });
export const resumeIn = (afterMs: number): SliceEnd<never> => ({ kind: "continue", afterMs });

/** How long the current slice may still wait. Zero means: return `resumeIn(0)` at the next safe point. */
export interface SliceClock {
  leftMs(): number;
}

/** A slice with no end, for a caller that runs a task in one go. */
export const oneSlice: SliceClock = { leftMs: () => Number.POSITIVE_INFINITY };

/** Where a task's run is: `attempt` counts from 1 and rises only after a failure or a timeout, never after `continue`. */
export interface RunProgress {
  attempt: number;
  attemptStartedAt: number;
}

export type AfterSlice = { kind: "finish"; value: unknown } | { kind: "slice"; next: RunProgress; afterMs: number } | { kind: "fail"; reason: string };

export type SliceResult = SliceEnd<unknown> | { kind: "failed"; reason: string };

/** What the run does after a slice: an attempt past its task's time limit fails as one that threw, and a failed attempt is retried as RETRY says. */
export function afterSlice(task: TaskName | null, at: RunProgress, end: SliceResult, now: number): AfterSlice {
  if (end.kind === "done") return { kind: "finish", value: end.value };
  const limitMs = task ? TASK_TIMEOUT_SECONDS[task] * 1_000 : FUNCTION_LIMIT_MS;
  const timedOut = end.kind === "continue" && now - at.attemptStartedAt >= limitMs;
  if (end.kind === "continue" && !timedOut) return { kind: "slice", next: at, afterMs: end.afterMs };
  const reason = end.kind === "failed" ? end.reason : `the task ran longer than ${limitMs / 1_000} s`;
  const retry = task ? RETRY[task] : { maxRetries: 0, waitDurationMs: 0, backoffScaling: 1 };
  if (at.attempt > retry.maxRetries) return { kind: "fail", reason };
  const afterMs = retry.waitDurationMs * retry.backoffScaling ** (at.attempt - 1);
  return { kind: "slice", next: { attempt: at.attempt + 1, attemptStartedAt: now + afterMs }, afterMs };
}
