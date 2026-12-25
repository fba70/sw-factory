import { and, eq } from "drizzle-orm";
import type { Queryable } from "./pool";
import { accounts } from "./schema";

export const GITHUB_PROVIDER = "github";

/** The GitHub user a factory user proved to be. It signs nobody in. */
export interface GitHubAccountLink {
  /** Better Auth's id of the link, which unlinking names. */
  linkId: string;
  gitHubId: number;
  login: string | null;
}

export async function gitHubAccountOf(db: Queryable, userId: string): Promise<GitHubAccountLink | null> {
  const [row] = await db
    .select({ linkId: accounts.id, accountId: accounts.accountId, login: accounts.login })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, GITHUB_PROVIDER)));
  return row ? { linkId: row.linkId, gitHubId: Number(row.accountId), login: row.login } : null;
}

/** `linkId` names the link the page showed, so a stale page cannot remove a newer one. */
export async function disconnectGitHubAccount(db: Queryable, userId: string, linkId: string): Promise<void> {
  await db.delete(accounts).where(and(eq(accounts.id, linkId), eq(accounts.userId, userId), eq(accounts.providerId, GITHUB_PROVIDER)));
}
