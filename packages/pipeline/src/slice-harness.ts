import type { SliceClock, SliceEnd } from "@factory/core";
import { type AdvanceInput, type AdvanceResult, advanceJob as advanceJobSlice } from "./job/advance-job";
import type { JobDeps } from "./job/deps";

/** Ends the slice at every safe point, as if the function's time was always up. */
export const noTime: SliceClock = { leftMs: () => 0 };

/** Runs slices as the workflow does, one after another, until the task is done. `everyMs` stands in for the waits between them. */
export async function driveSlices<T>(slice: () => Promise<SliceEnd<T>>, { max = 2_000, everyMs = 10 }: { max?: number; everyMs?: number } = {}): Promise<T> {
  for (let n = 1; n <= max; n++) {
    const end = await slice();
    if (end.kind === "done") return end.value;
    await new Promise((resolve) => setTimeout(resolve, Math.min(end.afterMs, everyMs) || everyMs));
  }
  throw new Error(`the task was not done after ${max} slices`);
}

export const advanceJob = (deps: JobDeps, input: AdvanceInput): Promise<AdvanceResult> => driveSlices(() => advanceJobSlice(deps, input));
