import type { ProvisionHash, RecipeHash, RepoFullName, SnapshotId } from "@factory/core";
import { type Queryable, type ReadyWarmSnapshot, readyWarmSnapshot, retireWarmSnapshot } from "@factory/db";
import type { CreateSandbox, SandboxClient, SandboxInfo } from "@factory/sandbox";
import { classify } from "./failure";

export interface SnapshotSandboxDeps {
  db: Queryable;
  sandboxes: Pick<SandboxClient, "create" | "getSnapshot">;
  provisionHash: ProvisionHash;
  log: (msg: string, fields?: Record<string, unknown>) => void;
}

/** The repo and pinned recipe whose warm snapshot a sandbox may start from; null starts from the agent image. */
export type WarmFor = { repo: RepoFullName; recipeHash: RecipeHash } | null;

/**
 * The repo's newest ready warm snapshot for the pinned recipe on the current agent image, or null for the image itself.
 * Jobs still run setup, so a warm snapshot only makes it faster and never decides what the job sees.
 */
export const sandboxSource = async ({ db, provisionHash }: Pick<SnapshotSandboxDeps, "db" | "provisionHash">, warm: WarmFor): Promise<ReadyWarmSnapshot | null> =>
  warm ? await readyWarmSnapshot(db, { ...warm, provisionHash }) : null;

/** Tries the warm snapshot once, then the image. A snapshot the platform no longer has retires its row. */
export async function createSandbox(deps: SnapshotSandboxDeps, spec: Omit<CreateSandbox, "source">, warm: WarmFor = null): Promise<{ sandbox: SandboxInfo; snapshotId: SnapshotId | null }> {
  const ready = await sandboxSource(deps, warm);
  const warmed = ready ? await createFrom(deps, ready, spec) : null;
  if (ready && warmed) return { sandbox: warmed, snapshotId: ready.snapshotId };
  return { sandbox: await deps.sandboxes.create({ ...spec, source: { kind: "image" } }), snapshotId: null };
}

/** Null when the platform no longer has the snapshot. */
async function createFrom(deps: SnapshotSandboxDeps, ready: ReadyWarmSnapshot, spec: Omit<CreateSandbox, "source">): Promise<SandboxInfo | null> {
  try {
    return await deps.sandboxes.create({ ...spec, source: { kind: "snapshot", snapshotId: ready.snapshotId } });
  } catch (error) {
    if (classify(error).kind === "transient") throw error;
    const found = await deps.sandboxes.getSnapshot(ready.snapshotId);
    if (found?.status === "available") throw error;
    if (found?.status === "creating") throw new Error(`ready warm snapshot ${ready.id} points at ${ready.snapshotId}, which is still being created: ${String(error)}`);
    const retired = await retireWarmSnapshot(deps.db, ready.id);
    deps.log("the ready warm snapshot is unusable", { buildId: ready.id, snapshotId: ready.snapshotId, snapshotStatus: found?.status ?? "not found", retired, error: String(error) });
    return null;
  }
}
