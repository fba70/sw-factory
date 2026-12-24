import { ActorId, DEFAULT_SETTINGS, RepoFullName } from "@factory/core";
import { changeSettings, createDatabase, removeMember, setRepoEnabled } from "@factory/db";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const RUN_DIR = process.env.VERIFY_RUN_DIR ?? join(import.meta.dir, "../../../../.verify/current");
const runEnv = () => Object.fromEntries([...readFileSync(join(RUN_DIR, "env"), "utf8").matchAll(/^([A-Z_]+)=(.*)$/gm)].map((m) => [m[1]!, m[2]!]));

// Each check that touches shared state (a member seat, a source connection, linked accounts) clears it before it starts
// and again in its `finally`, so the checks pass in any order on one factory.

/**
 * Leaves `login` with no live seat and no saved browser state, so a check that invites it does not depend on which
 * check ran before. Call it before a check invites the login and again in its `finally`. It removes through
 * removeMember, the write path the Members page uses, as the owner.
 */
const ownerActor = async (database: ReturnType<typeof createDatabase>) => {
  const owner = await database.pool.query<{ actor: string }>("select 'user:' || a.user_id as actor from owner_binding b join accounts a on a.provider_id = 'github' and a.account_id = b.github_id");
  return ActorId.parse(owner.rows[0]?.actor);
};

/** Puts the workspace settings back to what up.sh's db:migrate seeds (3 running jobs, Claude Code, the default rate), through changeSettings as the owner. */
export async function freshSettings(): Promise<void> {
  const database = createDatabase(runEnv().DATABASE_URL ?? "", 1);
  try {
    await changeSettings(database.db, { next: { ...DEFAULT_SETTINGS, maxRunning: 3 }, by: await ownerActor(database), requestId: randomUUID() });
  } finally {
    await database.end();
  }
}

export async function freshSeat(login: string): Promise<void> {
  const database = createDatabase(runEnv().DATABASE_URL ?? "", 1);
  try {
    const live = await database.pool.query<{ state: string }>("select state from members where login = $1 and state <> 'removed'", [login]);
    if (live.rows.length > 0) {
      const result = await removeMember(database.db, { login, by: await ownerActor(database), requestId: randomUUID(), now: new Date() });
      if (result.kind !== "removed") throw new Error(`could not clear ${login}'s seat: ${result.kind === "refused" ? result.reason : result.kind}`);
    }
  } finally {
    await database.end();
  }
  for (const file of [`${login}.json`, `${login}-again.json`, `${login}-revoked.json`]) rmSync(join(RUN_DIR, file), { force: true });
}

/**
 * Disconnects the sources and drops every linked account, as on a factory where neither was ever set up. Neither table is
 * a fold of the event log, and the dashboard has no Disconnect for a source, so this deletes the rows.
 */
export async function clearSources(sources: readonly ("slack" | "linear")[]): Promise<void> {
  const database = createDatabase(runEnv().DATABASE_URL ?? "", 1);
  try {
    await database.pool.query("delete from identity_links where provider = any($1)", [sources]);
    await database.pool.query("delete from source_connections where source = any($1)", [sources]);
  } finally {
    await database.end();
  }
}

/** Drops the passkeys of `login`, as before the owner ever added one. Better Auth's table, not a fold of the event log. */
export async function freshPasskeys(login: string): Promise<void> {
  const database = createDatabase(runEnv().DATABASE_URL ?? "", 1);
  try {
    await database.pool.query("delete from passkeys where user_id in (select id from users where github_login = $1)", [login]);
  } finally {
    await database.end();
  }
}

/** Enables or disables a repository a check seeded, through setRepoEnabled. A check enables its repository when it starts, since an earlier run may have left it disabled, and disables it at the end, so a later check's New job form is not offered it. */
export async function setSeededRepo(name: string, enabled: boolean): Promise<void> {
  const database = createDatabase(runEnv().DATABASE_URL ?? "", 1);
  try {
    await setRepoEnabled(database.db, { repo: RepoFullName.parse(name), by: await ownerActor(database), requestId: randomUUID() }, enabled);
  } finally {
    await database.end();
  }
}
