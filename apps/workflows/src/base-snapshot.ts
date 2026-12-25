import { schemaWaitMs } from "@factory/core";
import { awaitSchema, baseSnapshotStore, createDatabase } from "@factory/db";
import { buildBaseSnapshot, connectPlatform } from "@factory/sandbox";

type Env = Record<string, string | undefined>;

export async function runBuildBaseSnapshot(owner: string, env: Env = process.env) {
  const platform = connectPlatform(env, "buildBaseSnapshot", ["DATABASE_URL"]);
  const [sandboxes, groupId] = [await platform.sandboxes(), await platform.groupId()];
  const database = createDatabase(env.DATABASE_URL as string, 2);
  try {
    await awaitSchema(database.pool, { waitMs: schemaWaitMs("buildBaseSnapshot") });
    const result = await buildBaseSnapshot({ sandboxes, store: baseSnapshotStore(database), groupId, owner });
    const { id, provisionHash, snapshotId, sandboxGroupId } = result.snapshot;
    return { outcome: result.outcome, buildId: id, provisionHash, snapshotId, sandboxGroupId, ...(result.outcome === "built" ? { versions: result.versions } : {}) };
  } finally {
    await database.end();
  }
}
