import type { SnapshotId, WarmSnapshotBuildId } from "@factory/core";
import { type Db, heartbeatWarmSnapshotBuild, type WarmBuildLease } from "@factory/db";
import type { SandboxClient } from "@factory/sandbox";

/** A build's row is leased to one run: the run heartbeats it, and any write through a lease it lost fails. */
export const BUILD_LEASE = { heartbeatMs: 30_000, pollMs: 15_000, staleMs: 3 * 60_000 };

/** Above the task's own limit, so a builder outlives only a run that died. */
export const BUILDER_TIMEOUT_SECONDS = 2 * 3_600;

export type Log = (msg: string, fields?: Record<string, unknown>) => void;

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A builder sandbox is named after its row, so an abandoned build's sandbox is found and terminated by the row's id. */
export async function terminateBuilder(sandboxes: Pick<SandboxClient, "listFirstPage" | "terminate">, buildId: string, log: Log): Promise<void> {
  try {
    for (const sandbox of await sandboxes.listFirstPage({ name: buildId })) {
      if (sandbox.status !== "terminated") await sandboxes.terminate(sandbox.id);
    }
  } catch (error) {
    log("could not terminate a builder sandbox", { buildId, error: message(error) });
  }
}

/** Heartbeats the lease until `stop`; the signal aborts once the row belongs to nobody or another run. Claiming it again at the start of a slice is a heartbeat too. */
export function keepLease(db: Db, lease: WarmBuildLease, label: string, heartbeatMs: number, log: Log) {
  const lost = new AbortController();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const beat = async () => {
    const at = new Date();
    try {
      if ((await heartbeatWarmSnapshotBuild(db, lease)) === "lost") return lost.abort(new Error(`snapshot build ${lease.id} lost its lease`));
      log(`${label} at=${at.toISOString()}`, { buildId: lease.id });
    } catch (error) {
      log("snapshot build heartbeat failed", { buildId: lease.id, error: message(error) });
    }
    if (!stopped) timer = setTimeout(beat, heartbeatMs);
  };
  timer = setTimeout(beat, heartbeatMs);
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
  };
  return { signal: lost.signal, stop };
}

/**
 * The first ready row whose snapshot the platform still has. A missing or failed snapshot retires its row and the next is
 * tried; one still being created means a row was marked ready too early, which throws.
 */
export async function usableReady<R extends { id: WarmSnapshotBuildId; snapshotId: SnapshotId }>(
  sandboxes: Pick<SandboxClient, "getSnapshot">,
  rows: { find: () => Promise<R | null>; retire: (id: R["id"]) => Promise<boolean> },
  log: Log,
): Promise<R | null> {
  for (let existing = await rows.find(); existing; existing = await rows.find()) {
    const found = await sandboxes.getSnapshot(existing.snapshotId);
    if (found?.status === "available") return existing;
    if (found?.status === "creating") throw new Error(`ready snapshot build ${existing.id} points at ${existing.snapshotId}, which is still being created`);
    const retired = await rows.retire(existing.id);
    log("ready snapshot is gone", { buildId: existing.id, snapshotId: existing.snapshotId, snapshotStatus: found?.status ?? "not found", retired });
  }
  return null;
}
