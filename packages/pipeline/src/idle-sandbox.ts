import type { SandboxId } from "@factory/core";
import { type Db, idleSandboxes, type Queryable } from "@factory/db";
import type { SandboxClient } from "@factory/sandbox";
import { sql } from "drizzle-orm";

export interface IdleStopDeps {
  db: Db;
  sandboxes: Pick<SandboxClient, "stop">;
  log: (msg: string, fields?: Record<string, unknown>) => void;
}

const lock = (tx: Queryable, sandboxId: SandboxId) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`sandbox-stop:${sandboxId}`}, 0))`);

/**
 * Stops a job's sandbox once nothing uses it: its files stay, and the next exec resumes it. A stop that fails is only
 * logged, since reconcile stops an idle sandbox again. The lock spans the check and the stop, so work that begins
 * meanwhile waits in `afterIdleStop` and no stop lands on it.
 */
export async function stopIfIdle(deps: IdleStopDeps, sandboxId: SandboxId): Promise<boolean> {
  try {
    return await deps.db.transaction(async (tx) => {
      await lock(tx, sandboxId);
      if ((await idleSandboxes(tx, [sandboxId])).length === 0) return false;
      await deps.sandboxes.stop(sandboxId);
      deps.log("idle sandbox stopped", { sandboxId });
      return true;
    });
  } catch (error) {
    deps.log("could not stop the idle sandbox", { sandboxId, error: String(error) });
    return false;
  }
}

/** Waits out a stop decided before this work was recorded. */
export const afterIdleStop = (db: Db, sandboxId: SandboxId): Promise<void> =>
  db.transaction(async (tx) => {
    await lock(tx, sandboxId);
  });
