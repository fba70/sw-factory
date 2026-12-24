import { JobId } from "@factory/core";
import type { Snapshot } from "./expect";
import type { PullView, RepoReader, RepoSnapshot } from "./github";
import type { Clock } from "./clock";
import type { JobView, Ops, OpsInputs, OpsOutput, OpsTask, TurnView } from "./ops";

export const JOB = JobId.parse("dashboard:2f6c1f0e-7f53-4c55-9a43-0d6a3f3c1a01");

export function jobView(over: Partial<JobView> = {}): JobView {
  return { job: JOB, stage: "implementing", attempt: 1, question: null, pr: { number: null, state: "none", head: null }, turns: [], controls: [], ...over };
}

export const turnView = (over: Partial<TurnView> & Pick<TurnView, "n">): TurnView => ({
  id: `turn_${over.n}`,
  attempt: 1,
  kind: "start",
  state: "pending",
  outcome: null,
  sessionId: null,
  resumed: null,
  runId: null,
  sandboxId: null,
  generation: 1,
  ...over,
});

export const pull = (over: Partial<PullView> & Pick<PullView, "number" | "head">): PullView => ({ title: `PR ${over.number}`, body: "", state: "open", merged: false, ...over });

export const repo = (over: Partial<RepoSnapshot> = {}): RepoSnapshot => ({ pulls: [], comments: {}, files: {}, ...over });

export const snap = (over: Partial<Snapshot> = {}): Snapshot => ({ job: null, takeover: null, command: null, repo: null, kill: null, sandbox: null, ...over });

export const emptyRepo: RepoReader = { read: async (): Promise<RepoSnapshot> => repo() };

export function fakeClock(start = 0): Clock & { slept: number[] } {
  let now = start;
  const slept: number[] = [];
  return { slept, now: () => now, sleep: async (ms) => void (slept.push(ms), (now += ms)) };
}

export function fakeOps(states: Partial<JobView>[], replies: Partial<{ [T in OpsTask]: (args: OpsInputs[T]) => OpsOutput<T> }> = {}) {
  const calls: { task: OpsTask; args: unknown[] }[] = [];
  let read = 0;
  const ops: Ops = {
    async run(task, ...args) {
      calls.push({ task, args });
      const reply = replies[task] as ((a: typeof args) => unknown) | undefined;
      if (reply) return reply(args) as never;
      if (task === "smokeTurn") return { job: JOB, attempt: 1, turn: "turn_1", runId: "trn-1" } as never;
      if (task === "jobState") return jobView(states[Math.min(read++, states.length - 1)]) as never;
      throw new Error(`unscripted ${task}`);
    },
  };
  return { ops, calls };
}
