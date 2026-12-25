import { AttemptNumber, JobId, type SandboxId, type SandboxOwner, SWEEP, TURN_STATES, isTerminalTurn, type WarmSnapshotBuildId } from "@factory/core";
import { commandEnded, commandRequested } from "@factory/events";
import { and, eq, inArray, notExists, or, sql } from "drizzle-orm";
import { checksOwners } from "./checks";
import { sandboxNameOf } from "./jobs";
import type { Queryable } from "./pool";
import { attempts, events, jobs, turns, warmSnapshots } from "./schema";

export async function sandboxOwners(db: Queryable, names: readonly string[]): Promise<Map<string, SandboxOwner>> {
  const owners = new Map<string, SandboxOwner>(names.map((name) => [name, { kind: "none" }]));
  if (names.some((name) => name.startsWith(SWEEP.jobPrefix))) {
    const rows = await db
      .select({ id: jobs.id, current: jobs.attempt, stage: jobs.stage, n: attempts.n, attached: attempts.sandboxId, keepUntil: attempts.keepUntil })
      .from(jobs)
      .innerJoin(attempts, eq(attempts.job, jobs.id));
    for (const row of rows) {
      const name = sandboxNameOf(JobId.parse(row.id), AttemptNumber.parse(row.n));
      if (!owners.has(name)) continue;
      owners.set(
        name,
        row.n === row.current ? { kind: "attempt", current: true, attached: row.attached, terminal: row.stage === "failed" || row.stage === "merged" } : { kind: "attempt", current: false, keepUntil: row.keepUntil },
      );
    }
  }
  const builds = names.filter((name) => name.startsWith(SWEEP.buildPrefix));
  if (builds.length > 0) {
    for (const row of await db.select({ id: warmSnapshots.id, status: warmSnapshots.status }).from(warmSnapshots).where(inArray(warmSnapshots.id, builds as WarmSnapshotBuildId[]))) {
      owners.set(row.id, { kind: "build", building: row.status === "building" });
    }
  }
  for (const [name, owner] of await checksOwners(db, names.filter((name) => name.startsWith(SWEEP.checksPrefix)))) owners.set(name, owner);
  return owners;
}

const LIVE_TURN_STATES = TURN_STATES.filter((state) => !isTerminalTurn(state));

/**
 * The job sandboxes among `ids` that no work uses now: the attempt has no turn that is pending or running, no PR on its way,
 * and no command that has not ended. Their files are all that is left to keep, so the pipeline may stop them.
 */
export async function idleSandboxes(db: Queryable, ids: readonly SandboxId[]): Promise<SandboxId[]> {
  if (ids.length === 0) return [];
  const busyTurn = db
    .select({ one: sql`1` })
    .from(turns)
    .where(and(eq(turns.job, attempts.job), eq(turns.attempt, attempts.n), or(inArray(turns.state, LIVE_TURN_STATES), eq(sql`${turns.prFold}->>'state'`, "in_flight"))));
  const openCommand = sql`(
    select 1 from ${events} asked where asked.stream = 'attempt:' || ${attempts.job} || '#' || ${attempts.n} and asked.type = ${commandRequested.type}
      and not exists (select 1 from ${events} ended where ended.stream = asked.stream and ended.type = ${commandEnded.type} and ended.payload->>'id' = asked.payload->>'id'))`;
  const rows = await db
    .select({ sandboxId: attempts.sandboxId })
    .from(attempts)
    .where(and(inArray(attempts.sandboxId, [...ids]), notExists(busyTurn), sql`not exists ${openCommand}`));
  return rows.flatMap((row) => row.sandboxId ?? []);
}
