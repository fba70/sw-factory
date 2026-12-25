import { externalName, parseActor, type Principal, principalOf } from "@factory/core";
import { and, eq, inArray } from "drizzle-orm";
import { GITHUB_PROVIDER } from "./accounts";
import type { Queryable } from "./pool";
import { accounts, members, ownerBinding, users } from "./schema";

export async function resolveActors(db: Queryable, actors: readonly string[]): Promise<Record<string, string>> {
  const ids = actors.flatMap((actor) => {
    const ref = parseActor(actor);
    return ref.kind === "user" ? [ref.id] : [];
  });
  const found = ids.length ? await db.select({ id: users.id, email: users.email }).from(users).where(inArray(users.id, ids)) : [];
  const email = new Map(found.map((u) => [u.id, u.email]));
  return Object.fromEntries(
    actors.map((actor) => {
      const ref = parseActor(actor);
      return [actor, ref.kind === "user" ? (email.get(ref.id) ?? actor) : (externalName(ref) ?? actor)];
    }),
  );
}

const ownerQuery = (db: Queryable) => db.select({ id: users.id, email: users.email }).from(ownerBinding).innerJoin(users, eq(users.id, ownerBinding.userId));

/** When the owner first signed in; null before it. */
export async function ownerBoundAt(db: Queryable): Promise<Date | null> {
  const [row] = await db.select({ boundAt: ownerBinding.boundAt }).from(ownerBinding);
  return row?.boundAt ?? null;
}

export async function ownerPrincipal(db: Queryable): Promise<Principal | null> {
  const [owner] = await ownerQuery(db);
  return owner ? principalOf(owner, "owner") : null;
}

/** What this user may act as now: the bound owner, an active member, or nobody. */
export async function principalOfUser(db: Queryable, userId: string): Promise<Principal | null> {
  const [owner] = await ownerQuery(db).where(eq(users.id, userId));
  if (owner) return principalOf(owner, "owner");
  const [member] = await db
    .select({ id: users.id, email: users.email })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(and(eq(members.userId, userId), eq(members.state, "active")));
  return member ? principalOf(member, "member") : null;
}

/** The principal who connected this GitHub account on their account page. */
export async function principalOfGitHubUser(db: Queryable, gitHubId: number): Promise<Principal | null> {
  const [linked] = await db
    .select({ userId: accounts.userId })
    .from(accounts)
    .where(and(eq(accounts.providerId, GITHUB_PROVIDER), eq(accounts.accountId, String(gitHubId))));
  return linked ? principalOfUser(db, linked.userId) : null;
}
