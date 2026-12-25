import { attemptBranch, type JobId } from "@factory/core";
import { jobKeyOf } from "@factory/db";
import { jobCommentMarker } from "@factory/github";
import { type PullView, REVERT_MARKER_PREFIX, type RepoQuery, type RepoSnapshot } from "./github";
import type { Expect, ExpectKind } from "./model";
import type { CommandView, JobView, TakeoverView, TurnView } from "./ops";

export interface Snapshot {
  job: JobView | null;
  takeover: TakeoverView | null;
  command: CommandView | null;
  repo: RepoSnapshot | null;
  kill: { turn: string; runId: string; attempts: number } | null;
  sandbox: { id: string; status: string } | null;
}

export interface ReadPlan {
  job: boolean;
  run: boolean;
  sandbox: boolean;
  repo: (Omit<RepoQuery, "heads"> & { jobHeads: boolean }) | null;
}

interface Needs {
  job: boolean;
  heads: boolean;
  reverts: boolean;
  run?: true;
  sandbox?: true;
}

type Check<K extends ExpectKind> = (e: Extract<Expect, { kind: K }>, s: Snapshot) => string[];

const LIVE: ReadonlySet<string> = new Set(["pending", "running"]);

export const jobBranches = (job: JobId, attempt: number) => Array.from({ length: attempt }, (_, i) => attemptBranch(jobKeyOf(job), i + 1));

const withJob = (s: Snapshot, check: (job: JobView) => string[]) => (s.job ? check(s.job) : ["no job state was read"]);

const withRepo = (s: Snapshot, check: (job: JobView, repo: RepoSnapshot) => string[]) => withJob(s, (job) => (s.repo ? check(job, s.repo) : ["the demo repo was not read"]));

const isRevertOf = (number: number) => (p: PullView) => p.body.includes(REVERT_MARKER_PREFIX) && p.title.endsWith(`(#${number})`);

const list = (pulls: readonly PullView[]) => pulls.map((p) => `#${p.number}`).join(", ");

function prMerged(job: JobView, repo: RepoSnapshot): string[] {
  if (job.pr.number === null) return ["the job has no PR number"];
  const pull = repo.pulls.find((p) => p.number === job.pr.number);
  if (!pull) return [`PR #${job.pr.number} is not on any of the job's branches on GitHub`];
  return pull.merged ? [] : [`PR #${pull.number} is ${pull.state} and not merged on GitHub`];
}

function duplicates(job: JobView, repo: RepoSnapshot): string[] {
  const branches = jobBranches(job.job, job.attempt);
  const ours = repo.pulls.filter((p) => branches.includes(p.head));
  const marker = jobCommentMarker(job.job);
  const merged = ours.filter((p) => p.merged);
  return [
    ...branches.flatMap((b) => {
      const on = ours.filter((p) => p.head === b);
      return on.length > 1 ? [`branch ${b} has ${on.length} PRs: ${list(on)}`] : [];
    }),
    ...ours.flatMap((p) => {
      const count = (repo.comments[p.number] ?? []).filter((c) => c.bot && c.body.includes(marker)).length;
      return count > 1 ? [`PR #${p.number} has ${count} factory comments for the job`] : [];
    }),
    ...(merged.length > 1 ? [`the job has ${merged.length} merged PRs: ${list(merged)}`] : []),
    ...merged.flatMap((p) => {
      const reverts = repo.pulls.filter(isRevertOf(p.number));
      return reverts.length > 1 ? [`PR #${p.number} has ${reverts.length} revert PRs: ${list(reverts)}`] : [];
    }),
  ];
}

function resumed(job: JobView): string[] {
  const at = job.turns.findLastIndex((t) => t.kind === "answer");
  if (at === -1) return ["no turn has run since the question was answered"];
  const asked = job.turns[at - 1];
  const answer = job.turns[at] as TurnView;
  if (!asked) return [`answer turn ${answer.n} has no turn before it that asked`];
  if (asked.sessionId === null) return [`turn ${asked.n}, which asked, has no session id`];
  if (answer.sessionId === null) return [`answer turn ${answer.n} is ${answer.state} and has no session yet`];
  return [
    ...(answer.sessionId === asked.sessionId ? [] : [`answer turn ${answer.n} ran session ${answer.sessionId}, not ${asked.sessionId} from turn ${asked.n}`]),
    ...(answer.resumed === true ? [] : [`answer turn ${answer.n} reports resumed ${answer.resumed}, expected true`]),
  ];
}

function selfKilled(job: JobView, kill: Snapshot["kill"]): string[] {
  if (!kill) return ["no self-kill run was started or read"];
  const turn = job.turns.find((t) => t.id === kill.turn);
  if (!turn) return [`turn ${kill.turn} is not in the job's state`];
  const generation = turn.generation ?? 1;
  return kill.attempts > 1 || generation > 1 ? [] : [`turn ${turn.n} ran once (run ${kill.runId} has ${kill.attempts} attempt, generation ${generation}), so the crash point never fired`];
}

export const latestOf = (j: JobView) => j.turns.filter((t) => t.attempt === j.attempt).at(-1);

const JOB: Needs = { job: true, heads: false, reverts: false };

export const EXPECT: { [K in ExpectKind]: { needs: Needs; check: Check<K> } } = {
  stage: { needs: JOB, check: (e, s) => withJob(s, (j) => (j.stage === e.is ? [] : [`stage is ${j.stage}, expected ${e.is}`])) },
  stageIn: { needs: JOB, check: (e, s) => withJob(s, (j) => (e.in.includes(j.stage) ? [] : [`stage is ${j.stage}, expected ${e.in.join(" or ")}`])) },
  turnLive: {
    needs: JOB,
    check: (_, s) =>
      withJob(s, (j) => {
        const latest = j.turns.at(-1);
        return latest && LIVE.has(latest.state) ? [] : [`the latest turn is ${latest ? latest.state : "missing"}, expected pending or running`];
      }),
  },
  turnRunning: {
    needs: JOB,
    check: (_, s) =>
      withJob(s, (j) => {
        const latest = latestOf(j);
        return latest?.state === "running" ? [] : [`the latest turn is ${latest ? latest.state : "missing"}, expected running`];
      }),
  },
  turnsIdle: {
    needs: JOB,
    check: (_, s) =>
      withJob(s, (j) => {
        const live = j.turns.filter((t) => LIVE.has(t.state));
        return live.length === 0 ? [] : [`turn ${live.map((t) => t.n).join(", ")} of attempt ${j.attempt} is still live`];
      }),
  },
  questionOpen: { needs: JOB, check: (_, s) => withJob(s, (j) => (j.question ? [] : [`no question is open (stage ${j.stage})`])) },
  steerApplied: {
    needs: JOB,
    check: (_, s) =>
      withJob(s, (j) => {
        const steer = j.controls.filter((c) => c.kind === "steer").at(-1);
        if (!steer) return ["the job has no steer"];
        return steer.steerApplied ? [] : [`steer ${steer.id} is not applied yet`];
      }),
  },
  driver: {
    needs: { job: false, heads: false, reverts: false },
    check: (e, s) => {
      if (!s.takeover) return ["no take over or hand back ran"];
      const held = s.takeover.driver !== null;
      return held === e.held ? [] : [held ? "the job is still held by a driver" : "the job has no driver"];
    },
  },
  commandEnded: {
    needs: { job: false, heads: false, reverts: false },
    check: (e, s) => {
      const c = s.command?.command;
      if (!c) return ["no command ran"];
      if (c.state !== "ended" || !c.ended) return [`command ${s.command?.id} is ${c.state}`];
      return c.ended.outcome === e.outcome ? [] : [`command ${s.command?.id} ended ${c.ended.outcome}, expected ${e.outcome}`];
    },
  },
  commandSucceeded: {
    needs: { job: false, heads: false, reverts: false },
    check: (_, s) => {
      const c = s.command?.command;
      if (!c) return ["no command ran"];
      if (c.state !== "ended" || !c.ended) return [`command ${s.command?.id} is ${c.state}`];
      return c.ended.outcome === "ok" && c.ended.exit_code === 0 ? [] : [`command ${s.command?.id} ended ${c.ended.outcome} with exit ${c.ended.exit_code}`];
    },
  },
  merged: { needs: { job: true, heads: true, reverts: false }, check: (_, s) => withRepo(s, (j, repo) => [...(j.stage === "merged" ? [] : [`stage is ${j.stage}, expected merged`]), ...prMerged(j, repo)]) },
  reverted: {
    needs: { job: true, heads: true, reverts: true },
    check: (_, s) =>
      withRepo(s, (j, repo) => {
        if (j.pr.number === null) return ["the job has no PR number"];
        const reverts = repo.pulls.filter(isRevertOf(j.pr.number));
        if (reverts.length !== 1) return [`PR #${j.pr.number} has ${reverts.length} revert PRs, expected exactly one${reverts.length ? `: ${list(reverts)}` : ""}`];
        const [revert] = reverts;
        return revert?.merged ? [] : [`revert PR #${revert?.number} is ${revert?.state} and not merged`];
      }),
  },
  noDuplicates: { needs: { job: true, heads: true, reverts: true }, check: (_, s) => withRepo(s, duplicates) },
  resumed: { needs: JOB, check: (_, s) => withJob(s, resumed) },
  prOpened: { needs: JOB, check: (_, s) => withJob(s, (j) => (j.pr.number !== null ? [] : [`no PR is open yet (stage ${j.stage})`])) },
  lastTurnEnded: {
    needs: JOB,
    check: (e, s) =>
      withJob(s, (j) => {
        const latest = latestOf(j);
        return latest?.outcome === e.outcome ? [] : [`the latest turn ${latest ? `ended ${latest.outcome ?? "not yet"}` : "is missing"}, expected ${e.outcome}`];
      }),
  },
  selfKilled: { needs: { ...JOB, run: true }, check: (_, s) => withJob(s, (j) => selfKilled(j, s.kill)) },
  sandboxStopped: {
    needs: { ...JOB, sandbox: true },
    check: (_, s) => {
      if (!s.sandbox) return ["the sandbox status was not read"];
      return s.sandbox.status === "suspended" ? [] : [`sandbox ${s.sandbox.id} is ${s.sandbox.status}, expected suspended, which is how a stopped sandbox reads`];
    },
  },
  file: {
    needs: { job: false, heads: false, reverts: false },
    check: (e, s) => {
      const present = s.repo?.files[e.path];
      if (present === undefined) return [`${e.path} was not read`];
      if (present === e.present) return [];
      return [`${e.path} is ${present ? "present" : "absent"} on the default branch, expected ${e.present ? "present" : "absent"}${e.because ? `. ${e.because}` : ""}`];
    },
  },
};

const checkOne = <K extends ExpectKind>(e: Extract<Expect, { kind: K }>, s: Snapshot): string[] => EXPECT[e.kind].check(e, s);

export const check = (that: readonly Expect[], s: Snapshot): string[] => that.flatMap((e) => checkOne(e, s));

export function needsOf(that: readonly Expect[]): ReadPlan {
  const needs = that.map((e) => EXPECT[e.kind].needs);
  const files = that.flatMap((e) => (e.kind === "file" ? [e.path] : []));
  const heads = needs.some((n) => n.heads);
  const reverts = needs.some((n) => n.reverts);
  return { job: needs.some((n) => n.job), run: needs.some((n) => n.run), sandbox: needs.some((n) => n.sandbox), repo: heads || reverts || files.length > 0 ? { jobHeads: heads, reverts, files } : null };
}

export function terminalMiss(that: readonly Expect[], s: Snapshot): string | null {
  if (s.job?.stage !== "failed") return null;
  return that.some((e) => e.kind === "stage" && e.is === "failed") ? null : "the job failed";
}
