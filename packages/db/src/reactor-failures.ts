import { type JobId, type JobProgress, nextReactorFailure, type ReactorFailure, type ReactorFailures, REACTOR_LIMITS } from "@factory/core";
import { reactorFailed, reactorRecovered } from "@factory/events";
import { eq, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Db } from "./pool";
import { streamHead } from "./read";
import { jobs } from "./schema";
import { insertEvents, isDeadlock, VersionConflict } from "./store";
import { jobStream } from "./streams";

interface FailureRow {
  step: string;
  error: string;
  n: number;
  since: string;
  at: string;
  retryAt: string | null;
}

/** jobs.reactor_failure as stored: the current attempt's running failures and its newest give-up (`ReactorFailures`). */
export interface ReactorFailureRow {
  running: FailureRow | null;
  gaveUp: FailureRow | null;
}

export const reactorFailureOfPayload = (payload: z.infer<typeof reactorFailed.payload>, at: Date): ReactorFailure => ({
  step: payload.step,
  error: payload.error,
  n: payload.n,
  since: new Date(payload.since),
  at,
  retryAt: payload.retry_at === null ? null : new Date(payload.retry_at),
});

const failureRow = (f: ReactorFailure | null): FailureRow | null =>
  f && { step: f.step, error: f.error, n: f.n, since: f.since.toISOString(), at: f.at.toISOString(), retryAt: f.retryAt?.toISOString() ?? null };

const failureOf = (row: FailureRow | null | undefined): ReactorFailure | null =>
  row ? { step: row.step, error: row.error, n: row.n, since: new Date(row.since), at: new Date(row.at), retryAt: row.retryAt === null ? null : new Date(row.retryAt) } : null;

export const reactorFailuresOf = (row: ReactorFailureRow | null): ReactorFailures => ({ running: failureOf(row?.running), gaveUp: failureOf(row?.gaveUp) });

export const reactorFailureRow = (f: ReactorFailures): ReactorFailureRow | null => (f.running || f.gaveUp ? { running: failureRow(f.running), gaveUp: failureRow(f.gaveUp) } : null);

/**
 * The only writer of a run's failure. Under the jobs row lock it counts the failure once per backoff window and moves the
 * job's wake to the backoff, so reconcile runs the job again then and not on every tick. Returns when the job runs next.
 */
export async function recordReactorFailure(db: Db, job: JobId, failed: { step: string; error: string }, now: Date): Promise<{ recorded: boolean; retryAt: Date } | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ attempt: jobs.attempt, failure: jobs.reactorFailure }).from(jobs).where(eq(jobs.id, job)).for("update");
    if (!row) return null;
    const next = nextReactorFailure(reactorFailuresOf(row.failure).running, failed, now);
    const retryAt = next.kind === "rate_limited" ? next.retryAt : (next.failure.retryAt ?? now);
    if (next.kind === "record") {
      const { failure } = next;
      const version = await streamHead(tx, jobStream(job));
      const payload = { attempt: row.attempt, step: failure.step, error: failure.error, n: failure.n, since: failure.since.toISOString(), retry_at: retryAt.toISOString() };
      await insertEvents(tx, jobStream(job), [{ type: reactorFailed, source: "workflows", payload, idempotencyKey: `reactor-failed:${job}@${version}` }]);
    }
    await tx.execute(sql`
      insert into job_wakes (job, wake_at, version) values (${job}, ${retryAt.toISOString()}::timestamptz, 1)
      on conflict (job) do update set wake_at = excluded.wake_at, version = job_wakes.version + 1`);
    return { recorded: next.kind === "record", retryAt };
  });
}

/**
 * Something the reactor gave up on for good: an effect after an error no rule classifies or a lost run, or a lost command
 * it could not stop. It stays on the job until the next attempt or a dismiss. `subject.id` is the effect or command id.
 */
export async function recordGaveUp(db: Db, p: Pick<JobProgress, "job" | "attempt">, subject: { id: string; step: string }, attempts: number, error: string, now: Date): Promise<"recorded" | "already"> {
  const payload = { attempt: p.attempt.n, step: subject.step, error: error.slice(0, REACTOR_LIMITS.error), n: attempts, since: now.toISOString(), retry_at: null };
  return db.transaction(async (tx) => {
    const [row] = await insertEvents(tx, jobStream(p.job.id), [{ type: reactorFailed, source: "workflows", payload, idempotencyKey: `reactor-gave-up:${subject.id}` }]);
    return row?.inserted ? "recorded" : "already";
  });
}

/** A run that reached a wait after failing runs clears the failure, fenced on the job stream head it decided from. */
export async function recordReactorRecovered(db: Db, p: Pick<JobProgress, "job" | "attempt">, n: number): Promise<"recorded" | "already" | "conflict"> {
  const stream = jobStream(p.job.id);
  try {
    return await db.transaction(async (tx) => {
      const [row] = await insertEvents(tx, stream, [{ type: reactorRecovered, source: "workflows", payload: { attempt: p.attempt.n, n }, idempotencyKey: `reactor-recovered:${p.job.id}@${p.job.version}` }], {
        expectedVersion: p.job.version,
      });
      return row?.inserted ? "recorded" : "already";
    });
  } catch (error) {
    if ((error instanceof VersionConflict && error.stream === stream) || isDeadlock(error)) return "conflict";
    throw error;
  }
}
