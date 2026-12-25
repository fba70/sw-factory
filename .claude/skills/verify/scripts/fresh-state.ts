import { ActorId, actorOf, DEFAULT_SETTINGS, RepoFullName } from "@factory/core";
import { changeSettings, createDatabase, type Database, gitHubAccountOf, disconnectGitHubAccount, ownerPrincipal, removeMember, setRepoEnabled } from "@factory/db";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { runDir, runEnv } from "./run";

// Each check that touches shared state (a member seat, a source connection, linked accounts) clears it before it starts
// and again in its `finally`, so the checks pass in any order on one factory.

async function onDatabase<T>(work: (database: Database) => Promise<T>): Promise<T> {
  const database = createDatabase(runEnv().DATABASE_URL_UNPOOLED ?? "", 1);
  try {
    return await work(database);
  } finally {
    await database.end();
  }
}

export async function ownerId(database: Database): Promise<string> {
  const owner = await ownerPrincipal(database.db);
  if (!owner) throw new Error("the run has no owner; up.ts signs the owner in");
  return owner.id;
}

const ownerActor = async (database: Database): Promise<ActorId> => actorOf(await ownerId(database));

/** Puts the workspace settings back to what the first migration seeds (3 running jobs, Claude Code, the default rate). */
export const freshSettings = (): Promise<void> =>
  onDatabase(async (database) => {
    await changeSettings(database.db, { next: { ...DEFAULT_SETTINGS, maxRunning: 3 }, by: await ownerActor(database), requestId: randomUUID() });
  });

/** Leaves `email` with no live seat and hubot with no saved browser state, through the write path that the Members page uses. */
export async function freshSeat(email: string): Promise<void> {
  await onDatabase(async (database) => {
    const live = await database.pool.query("select 1 from members where email = $1 and state <> 'removed'", [email]);
    if (live.rows.length === 0) return;
    const result = await removeMember(database.db, { email, by: await ownerActor(database), requestId: randomUUID(), now: new Date() });
    if (result.kind !== "removed") throw new Error(`could not clear ${email}'s seat: ${result.kind}`);
  });
  rmSync(join(runDir(), "hubot.json"), { force: true });
}

/** Forgets how often each address and client asked for a code, so a check about something else never meets the limits. */
export const freshLimits = (): Promise<void> =>
  onDatabase(async (database) => {
    await database.pool.query("delete from rate_limits");
  });

export const withoutOwnersGitHub = (): Promise<void> =>
  onDatabase(async (database) => {
    const id = await ownerId(database);
    const account = await gitHubAccountOf(database.db, id);
    if (account) await disconnectGitHubAccount(database.db, id, account.linkId);
  });

/**
 * Disconnects the sources and drops every linked account, as on a factory where neither was ever set up. Neither table is
 * a fold of the event log, and the dashboard has no Disconnect for a source, so this deletes the rows.
 */
export const clearSources = (sources: readonly ("slack" | "linear")[]): Promise<void> =>
  onDatabase(async ({ pool }) => {
    await pool.query("delete from identity_links where provider = any($1)", [sources]);
    await pool.query("delete from source_connections where source = any($1)", [sources]);
  });

/** Enables or disables a repository a check seeded. A check enables its repository when it starts, since an earlier run may have left it disabled, and disables it at the end, so a later check's New job form is not offered it. */
export const setSeededRepo = (name: string, enabled: boolean): Promise<void> =>
  onDatabase(async (database) => {
    await setRepoEnabled(database.db, { repo: RepoFullName.parse(name), by: await ownerActor(database), requestId: randomUUID() }, enabled);
  });
