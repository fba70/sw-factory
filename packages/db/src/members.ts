import { type ActorId, actorOf, decideSeatChange, INVITE_TTL_MS, JobId, normalizeEmail, type Seat, type SeatDecisions } from "@factory/core";
import { memberInvited, memberJoined, memberRemoved } from "@factory/events";
import { eq } from "drizzle-orm";
import type { Db, Queryable, Tx } from "./pool";
import { events, jobs, members, sessions } from "./schema";
import { handBackFrom } from "./intents";
import { insertEvents, VersionConflict, withRetries } from "./store";
import { memberStream } from "./streams";

const SOURCE = "web";

type MemberRecord = typeof members.$inferSelect;

function seatOf(row: MemberRecord): Seat {
  const { email, version } = row;
  switch (row.state) {
    case "invited":
      if (row.expiresAt === null) throw new Error(`members row ${email} is invited without an expiry`);
      return { state: "invited", email, expiresAt: row.expiresAt, version };
    case "active":
      if (row.userId === null) throw new Error(`members row ${email} is active without a user`);
      return { state: "active", email, userId: row.userId, version };
    case "removed":
      return { state: "removed", email, version };
  }
}

/**
 * Every write to a seat locks its members row before it appends, so a write and the projection update of a concurrent one
 * never wait on each other in opposite orders.
 */
const lockSeat = async (tx: Tx, email: string) => (await tx.select().from(members).where(eq(members.email, email)).for("update"))[0];

export async function seatFor(db: Queryable, email: string): Promise<Seat | null> {
  const [row] = await db.select().from(members).where(eq(members.email, email.toLowerCase()));
  return row ? seatOf(row) : null;
}

/** `version` is the seat's stream version, which an Invite again, Revoke or Remove sends back so a stale page cannot act on a seat that changed under it. */
export type MemberRow = Pick<MemberRecord, "email" | "state" | "invitedBy" | "invitedAt" | "joinedAt" | "removedAt" | "expiresAt" | "version">;

export async function listMembers(db: Queryable): Promise<MemberRow[]> {
  return db
    .select({
      email: members.email,
      state: members.state,
      invitedBy: members.invitedBy,
      invitedAt: members.invitedAt,
      joinedAt: members.joinedAt,
      removedAt: members.removedAt,
      expiresAt: members.expiresAt,
      version: members.version,
    })
    .from(members)
    .orderBy(members.email);
}

/** True when the page acted on a seat version that is no longer current: another tab invited, revoked or a join landed since. */
const staleSeat = (row: MemberRecord | undefined, basedOn: number | undefined) => basedOn !== undefined && (row?.version ?? 0) !== basedOn;

const keyed = async (tx: Tx, key: string) => (await tx.select({ key: events.idempotencyKey }).from(events).where(eq(events.idempotencyKey, key))).length > 0;

export type InviteResult =
  | { kind: "invited"; email: string; expiresAt: Date }
  | { kind: "repeated" }
  | { kind: "stale" }
  | { kind: "refused"; reason: "bad_email" | Extract<SeatDecisions["invite"], { kind: "refuse" }>["reason"] };

/**
 * Invites an address, or gives an open or removed seat a new expiry. The invite holds no secret: only a person who reads the
 * code sent to the address can join. `basedOn` is the seat version the page showed: an invite from a page that missed a
 * revoke or a join is `stale`, so it cannot revive a seat the owner just closed. Without it the invite applies to whatever seat is current.
 */
export async function inviteMember(db: Db, input: { email: string; by: ActorId; requestId: string; ownerEmail: string | undefined; now: Date; basedOn?: number }): Promise<InviteResult> {
  const email = normalizeEmail(input.email);
  if (email === null) return { kind: "refused", reason: "bad_email" };
  const key = `member.invited:${email}:${input.requestId}`;
  return withRetries(() =>
    db.transaction(async (tx): Promise<InviteResult> => {
      if (await keyed(tx, key)) return { kind: "repeated" };
      const row = await lockSeat(tx, email);
      if (staleSeat(row, input.basedOn)) return { kind: "stale" };
      const decision = decideSeatChange(row ? seatOf(row) : null, { kind: "invite", email, ownerEmail: input.ownerEmail }, input.now);
      if (decision.kind === "refuse") return { kind: "refused", reason: decision.reason };
      const expiresAt = new Date(input.now.getTime() + INVITE_TTL_MS);
      const payload = { email, expires_at: expiresAt.toISOString(), by: input.by, request_id: input.requestId };
      const [appended] = await insertEvents(tx, memberStream(email), [{ type: memberInvited, source: SOURCE, payload, idempotencyKey: key }], { expectedVersion: decision.atVersion });
      return appended?.inserted ? { kind: "invited", email, expiresAt } : { kind: "repeated" };
    }),
  );
}

export type JoinRequest = { email: string; userId: string; atVersion: number };

/**
 * Records a join that decideSignIn made against the seat at `atVersion`. Two sign-ins of one user share
 * the key, so the second converges on the first. Anything else written to the seat since the decision makes it stale, and
 * the caller decides again on the fresh seat.
 */
export async function joinMember(db: Db, join: JoinRequest): Promise<"joined" | "stale"> {
  const payload = { email: join.email, by: actorOf(join.userId) };
  const key = `member.joined:${join.email}@${join.atVersion}:${join.userId}`;
  try {
    await db.transaction(async (tx) => {
      await lockSeat(tx, join.email);
      await insertEvents(tx, memberStream(join.email), [{ type: memberJoined, source: SOURCE, payload, idempotencyKey: key }], { expectedVersion: join.atVersion });
    });
    return "joined";
  } catch (error) {
    if (error instanceof VersionConflict) return "stale";
    throw error;
  }
}

export type RemoveResult = { kind: "removed"; email: string; was: "invited" | "member" | "removed"; handedBack: JobId[] } | { kind: "stale" } | { kind: "refused"; reason: "bad_email" | "not_invited" };

/**
 * Revokes an invite or removes a member. In the same transaction it ends that member's sessions and hands back, as `by`,
 * every job the member drives, so no removed member is left holding a job. A repeat writes the removal once and hands back
 * whatever the member still drives. `handedBack` names the jobs this call handed back, so the caller can kick them.
 * `basedOn` is the seat version the page showed, as for inviteMember: a revoke from a page that missed a new invite or a join
 * is `stale`, so the owner sees what changed before acting on it.
 */
export async function removeMember(db: Db, input: { email: string; by: ActorId; requestId: string; now: Date; basedOn?: number }): Promise<RemoveResult> {
  const email = normalizeEmail(input.email);
  if (email === null) return { kind: "refused", reason: "bad_email" };
  const key = `member.removed:${email}:${input.requestId}`;
  return withRetries(() =>
    db.transaction(async (tx): Promise<RemoveResult> => {
      const row = await lockSeat(tx, email);
      const alreadyRemoved = await keyed(tx, key);
      if (!alreadyRemoved && staleSeat(row, input.basedOn)) return { kind: "stale" };
      const decision = alreadyRemoved ? ({ kind: "unchanged" } as const) : decideSeatChange(row ? seatOf(row) : null, { kind: "remove" }, input.now);
      if (decision.kind === "refuse") return { kind: "refused", reason: decision.reason };
      if (decision.kind === "remove") {
        const payload = { email, by: input.by, request_id: input.requestId, was: decision.was };
        await insertEvents(tx, memberStream(email), [{ type: memberRemoved, source: SOURCE, payload, idempotencyKey: key }], { expectedVersion: decision.atVersion });
      }
      const userId = row?.userId ?? null;
      if (userId !== null) await endSessionsOf(tx, userId);
      const handedBack = userId === null ? [] : await handBackJobsOf(tx, userId, input.by, input.requestId);
      return { kind: "removed", email, was: decision.kind === "remove" ? decision.was : "removed", handedBack };
    }),
  );
}

export async function endSessionsOf(db: Queryable, userId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.userId, userId));
}

async function handBackJobsOf(tx: Tx, userId: string, by: ActorId, requestId: string): Promise<JobId[]> {
  const driver = actorOf(userId);
  const driven = await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.driver, driver)).orderBy(jobs.id);
  const handed: JobId[] = [];
  for (const { id } of driven) {
    const job = JobId.parse(id);
    if (await handBackFrom(tx, by, job, driver, requestId)) handed.push(job);
  }
  return handed;
}
