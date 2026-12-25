import { type ActorId, type JobId, normalizeEmail, parseActor, type StageMove, type StageVerdict } from "@factory/core";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { inviteMember, joinMember, seatFor } from "./members";
import type { Db, Tx } from "./pool";
import { users } from "./schema";
import { moveStage } from "./stage";

/**
 * A stage move stamped with the database clock, as every production move is. A claim and a retry stamp stage_at with
 * the database clock, so a test move stamped with the host clock is skipped as stale whenever the two clocks drift apart.
 */
export async function moveStageNow(tx: Tx, job: JobId, move: Omit<StageMove, "at">): Promise<StageVerdict> {
  const { rows } = await tx.execute<{ now: Date | string }>(sql`select now() as now`);
  return moveStage(tx, job, { ...move, at: new Date(rows[0]!.now) });
}

/** Gives a test actor what a member has in production: a user and an active seat. Safe to call again. */
export async function seatMember(db: Db, actor: ActorId): Promise<void> {
  const user = parseActor(actor);
  const email = user.kind === "user" ? normalizeEmail(`${user.id}@seat.test`) : null;
  if (user.kind !== "user" || email === null) throw new Error(`${actor} cannot hold a seat`);
  await db.insert(users).values({ id: user.id, name: "", email }).onConflictDoNothing();
  const invited = await inviteMember(db, { email, by: actor, requestId: randomUUID(), ownerEmail: undefined, now: new Date() });
  if (invited.kind === "refused" && invited.reason === "already_member") return;
  if (invited.kind !== "invited") throw new Error(`seating ${email} was ${invited.kind}`);
  const seat = await seatFor(db, email);
  if (!seat || (await joinMember(db, { email, userId: user.id, atVersion: seat.version })) !== "joined") throw new Error(`${email} did not join`);
}
export { retryFailedJob } from "./retry-fixture";
