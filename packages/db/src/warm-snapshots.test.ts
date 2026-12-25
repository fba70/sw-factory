import { ProvisionHash, RecipeHash, RepoFullName, SandboxId, SnapshotId, WarmKey, WarmSnapshotBuildId } from "@factory/core";
import { describeDb, freshDatabase, type TestDatabase, untilWaitingOnLock } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import {
  abandonStaleWarmSnapshotBuild,
  claimWarmSnapshotBuild,
  getWarmSnapshotBuild,
  heartbeatWarmSnapshotBuild,
  LeaseLost,
  markWarmSnapshotFailed,
  markWarmSnapshotReady,
  readyWarmSnapshot,
  readyWarmSnapshotForKey,
  recordWarmBuilderSandbox,
  retireWarmSnapshot,
  type WarmBuildLease,
  type WarmBuildPlan,
} from "./warm-snapshots";
import { migrate } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { seedRepo } from "./repos";
import { recipes, warmSnapshots } from "./schema";

const hex = () => randomBytes(32).toString("hex");
const recipeHash = RecipeHash.parse(hex());
const REPOS = 40;
let repoCount = 0;
/** Each plan has a repo of its own, because a repo has one building slot. */
const plan = (): WarmBuildPlan => ({ repo: RepoFullName.parse(`acme/warm-${++repoCount}`), warmKey: WarmKey.parse(hex()), recipeHash, provisionHash: ProvisionHash.parse(hex()), mainSha: "a".repeat(40) });
const sandbox = { id: SandboxId.parse("sbx-18p4gdc2crku7bikc738990cg") };
const snapshot = (n: number) => SnapshotId.parse(`snp-dc2cstj5lo3g009g81v${n}`);

async function seedRepos(pg: Database): Promise<void> {
  for (let i = 1; i <= REPOS; i++) await seedRepo(pg.db, RepoFullName.parse(`acme/warm-${i}`));
}

describeDb("warm snapshot builds on Postgres", () => {
  let database: TestDatabase;
  let pg: Database;

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 2);
    await seedRepos(pg);
    await pg.db.insert(recipes).values({ hash: recipeHash, recipe: {} as never });
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  const STALE_MS = 3 * 60_000;
  const FIRST = { rebuild: false };
  const claimed = async (build: WarmBuildPlan, owner: string = randomUUID()): Promise<WarmBuildLease> => {
    const claim = await claimWarmSnapshotBuild(pg.db, build, owner, FIRST);
    if (claim.kind !== "claimed") throw new Error(`expected a claim, got ${claim.kind}`);
    return claim.lease;
  };
  const reserve = async (build: WarmBuildPlan) => {
    const lease = await claimed(build);
    await recordWarmBuilderSandbox(pg.db, lease, sandbox);
    return lease;
  };
  const ageHeartbeat = (id: WarmSnapshotBuildId, ms: number) =>
    pg.db.update(warmSnapshots).set({ heartbeatAt: sql`now() - make_interval(secs => ${ms / 1_000})` }).where(eq(warmSnapshots.id, id));

  test("a claimed build is building under its lease, then holds its sandbox, then is ready with its snapshot", async () => {
    const build = plan();
    const lease = await claimed(build);
    const { id } = lease;
    expect(await getWarmSnapshotBuild(pg.db, id)).toMatchObject({ status: "building", ...build, sandboxId: null, leaseOwner: lease.owner, heartbeatAt: expect.any(Date) });

    await recordWarmBuilderSandbox(pg.db, lease, sandbox);
    expect(await getWarmSnapshotBuild(pg.db, id)).toMatchObject({ status: "building", sandboxId: sandbox.id });
    expect(await readyWarmSnapshotForKey(pg.db, build)).toBeNull();

    const ready = await markWarmSnapshotReady(pg.db, lease, snapshot(0));
    expect(ready).toMatchObject({ id, status: "ready", snapshotId: snapshot(0) });
    expect(await readyWarmSnapshotForKey(pg.db, build)).toEqual(ready);
  });

  test("the current ready snapshot is the newest ready one for that key; failed and other keys don't count", async () => {
    const build = plan();
    const failed = await reserve(build);
    await markWarmSnapshotFailed(pg.db, failed, "install exited 1");
    await markWarmSnapshotReady(pg.db, await reserve(build), snapshot(1));
    await pg.db.insert(warmSnapshots).values({ id: WarmSnapshotBuildId.parse(`warm_${randomUUID()}`), ...build, status: "ready", snapshotId: snapshot(2), finishedAt: sql`now() + interval '1 second'` });

    expect((await readyWarmSnapshotForKey(pg.db, build))?.snapshotId).toBe(snapshot(2));
    expect(await readyWarmSnapshotForKey(pg.db, plan())).toBeNull();
    expect(await getWarmSnapshotBuild(pg.db, failed.id)).toMatchObject({ status: "failed", error: "install exited 1" });
  });

  test("a ready snapshot counts only for its repo and key, and a job starts only from its recipe on its agent image", async () => {
    const build = plan();
    const lease = await reserve(build);
    await markWarmSnapshotReady(pg.db, lease, snapshot(4));

    expect(await readyWarmSnapshotForKey(pg.db, { ...build, repo: plan().repo })).toBeNull();
    expect(await readyWarmSnapshotForKey(pg.db, { ...build, warmKey: plan().warmKey })).toBeNull();
    expect((await readyWarmSnapshotForKey(pg.db, build))?.id).toBe(lease.id);
    expect((await readyWarmSnapshot(pg.db, build))?.id).toBe(lease.id);
    expect(await readyWarmSnapshot(pg.db, { ...build, provisionHash: plan().provisionHash }), "another agent image").toBeNull();
    expect(await readyWarmSnapshot(pg.db, { ...build, recipeHash: RecipeHash.parse(hex()) }), "another recipe").toBeNull();
  });

  test("retiring moves only a ready row to gone, keeps its snapshot, and drops it from the ready lookup", async () => {
    const build = plan();
    const lease = await reserve(build);
    const { id } = lease;
    expect(await retireWarmSnapshot(pg.db, id)).toBe(false);
    await markWarmSnapshotReady(pg.db, lease, snapshot(5));

    expect(await retireWarmSnapshot(pg.db, id)).toBe(true);
    const gone = await getWarmSnapshotBuild(pg.db, id);
    expect(gone).toMatchObject({ status: "gone", snapshotId: snapshot(5), retiredAt: expect.any(Date) });
    expect(await readyWarmSnapshotForKey(pg.db, build)).toBeNull();

    expect(await retireWarmSnapshot(pg.db, id)).toBe(false);
    expect(await getWarmSnapshotBuild(pg.db, id)).toEqual(gone);
    await expect(markWarmSnapshotReady(pg.db, lease, snapshot(6))).rejects.toBeInstanceOf(LeaseLost);
  });

  test("only a building row moves; a settled build stays settled", async () => {
    const lease = await reserve(plan());
    await markWarmSnapshotFailed(pg.db, lease, "boom");
    await expect(markWarmSnapshotReady(pg.db, lease, snapshot(3))).rejects.toBeInstanceOf(LeaseLost);
    await expect(recordWarmBuilderSandbox(pg.db, lease, sandbox)).rejects.toBeInstanceOf(LeaseLost);
    await expect(markWarmSnapshotFailed(pg.db, lease, "again")).rejects.toBeInstanceOf(LeaseLost);
    expect(await heartbeatWarmSnapshotBuild(pg.db, lease)).toBe("lost");
    expect(await getWarmSnapshotBuild(pg.db, lease.id)).toMatchObject({ status: "failed", error: "boom" });
  });

  test("the table refuses rows whose status and columns disagree", async () => {
    const base = { ...plan(), finishedAt: new Date() };
    await expect(pg.db.insert(warmSnapshots).values({ ...base, id: "warm_00000000-0000-0000-0000-000000000001" as never, status: "ready" }).execute()).rejects.toMatchObject({
      cause: { constraint: "warm_snapshots_ready_has_snapshot" },
    });
    await expect(pg.db.insert(warmSnapshots).values({ ...base, id: "warm_00000000-0000-0000-0000-000000000002" as never, status: "failed" }).execute()).rejects.toMatchObject({
      cause: { constraint: "warm_snapshots_failed_has_error" },
    });
    await expect(pg.db.insert(warmSnapshots).values({ ...base, id: "warm_00000000-0000-0000-0000-000000000003" as never, leaseOwner: "a", heartbeatAt: new Date() }).execute()).rejects.toMatchObject({
      cause: { constraint: "warm_snapshots_finished_iff_settled" },
    });
    const ready = { ...base, status: "ready" as const, snapshotId: snapshot(7) };
    await expect(pg.db.insert(warmSnapshots).values({ ...ready, id: "warm_00000000-0000-0000-0000-000000000004" as never, status: "gone" }).execute()).rejects.toMatchObject({
      cause: { constraint: "warm_snapshots_retired_iff_gone" },
    });
    await expect(pg.db.insert(warmSnapshots).values({ ...ready, id: "warm_00000000-0000-0000-0000-000000000005" as never, retiredAt: new Date() }).execute()).rejects.toMatchObject({
      cause: { constraint: "warm_snapshots_retired_iff_gone" },
    });
    await expect(pg.db.insert(warmSnapshots).values({ ...base, id: "warm_00000000-0000-0000-0000-000000000006" as never, status: "gone", retiredAt: new Date() }).execute()).rejects.toMatchObject({
      cause: { constraint: "warm_snapshots_ready_has_snapshot" },
    });
  });

  test("a second claim under a fresh lease is busy", async () => {
    const build = plan();
    const first = await claimed(build);

    const second = await claimWarmSnapshotBuild(pg.db, build, randomUUID(), FIRST);

    expect(second).toMatchObject({ kind: "busy", build: { id: first.id, status: "building", leaseOwner: first.owner, heartbeatAt: expect.any(Date) } });
    expect(await claimWarmSnapshotBuild(pg.db, plan(), randomUUID(), FIRST), "another repo builds on its own").toMatchObject({ kind: "claimed" });
    expect(await claimWarmSnapshotBuild(pg.db, build, first.owner, FIRST), "a retry of the same run adopts its row").toEqual({ kind: "claimed", lease: first, adopted: true });
    await markWarmSnapshotFailed(pg.db, first, "install exited 1");
    expect(await claimWarmSnapshotBuild(pg.db, build, randomUUID(), FIRST), "a settled row frees the claim").toMatchObject({ kind: "claimed", adopted: false });
  });

  test("a claim once the repo and key have a ready snapshot is settled and starts no build", async () => {
    const build = plan();
    const ready = await markWarmSnapshotReady(pg.db, await reserve(build), snapshot(0));

    expect(await claimWarmSnapshotBuild(pg.db, build, randomUUID(), FIRST)).toEqual({ kind: "settled" });
    const other = await claimed({ ...build, warmKey: plan().warmKey });
    await markWarmSnapshotFailed(pg.db, other, "another key has no ready snapshot, so it builds");
    expect(await retireWarmSnapshot(pg.db, ready.id)).toBe(true);
    expect(await claimWarmSnapshotBuild(pg.db, build, randomUUID(), FIRST), "a retired snapshot frees the claim").toMatchObject({ kind: "claimed", adopted: false });
  });

  test("a retry that adopts its own row refreshes the heartbeat, so a waiter cannot abandon it as stale", async () => {
    const build = plan();
    const lease = await reserve(build);
    await ageHeartbeat(lease.id, STALE_MS + 1_000);

    expect(await claimWarmSnapshotBuild(pg.db, build, lease.owner, FIRST)).toEqual({ kind: "claimed", lease, adopted: true });
    expect(await abandonStaleWarmSnapshotBuild(pg.db, build.repo, STALE_MS)).toBeNull();
    expect(await heartbeatWarmSnapshotBuild(pg.db, lease)).toBe("held");
  });

  test("markReady after a lost heartbeat throws LeaseLost", async () => {
    const build = plan();
    const lease = await reserve(build);
    expect(await heartbeatWarmSnapshotBuild(pg.db, lease)).toBe("held");
    await ageHeartbeat(lease.id, STALE_MS + 1_000);
    expect(await abandonStaleWarmSnapshotBuild(pg.db, build.repo, STALE_MS)).toMatchObject({ id: lease.id, status: "failed" });

    expect(await heartbeatWarmSnapshotBuild(pg.db, lease)).toBe("lost");
    await expect(markWarmSnapshotReady(pg.db, lease, snapshot(8))).rejects.toBeInstanceOf(LeaseLost);
    expect(await getWarmSnapshotBuild(pg.db, lease.id)).toMatchObject({ status: "failed", error: expect.stringContaining("abandoned stale") });
    expect(await readyWarmSnapshotForKey(pg.db, build)).toBeNull();
  });

  test("a heartbeat keeps the lease fresh, and a lease held by another owner is not this one's", async () => {
    const build = plan();
    const lease = await reserve(build);
    await ageHeartbeat(lease.id, STALE_MS + 1_000);
    expect(await heartbeatWarmSnapshotBuild(pg.db, lease)).toBe("held");
    expect(await abandonStaleWarmSnapshotBuild(pg.db, build.repo, STALE_MS)).toBeNull();
    const impostor = { id: lease.id, owner: randomUUID() };
    expect(await heartbeatWarmSnapshotBuild(pg.db, impostor)).toBe("lost");
    await expect(markWarmSnapshotReady(pg.db, impostor, snapshot(9))).rejects.toBeInstanceOf(LeaseLost);
    expect(await getWarmSnapshotBuild(pg.db, lease.id)).toMatchObject({ status: "building", leaseOwner: lease.owner });
  });

  test("abandonStale fails a stale row and leaves a fresh one", async () => {
    const build = plan();
    const stale = await reserve(build);
    const fresh = await reserve(plan());
    await ageHeartbeat(stale.id, STALE_MS + 1_000);
    await ageHeartbeat(fresh.id, STALE_MS - 30_000);

    expect(await abandonStaleWarmSnapshotBuild(pg.db, plan().repo, STALE_MS)).toBeNull();
    const abandoned = await abandonStaleWarmSnapshotBuild(pg.db, build.repo, STALE_MS);

    expect(abandoned).toMatchObject({ id: stale.id, status: "failed", sandboxId: sandbox.id, error: expect.stringContaining("abandoned stale") });
    expect(await getWarmSnapshotBuild(pg.db, fresh.id)).toMatchObject({ status: "building", leaseOwner: fresh.owner });
    expect(await abandonStaleWarmSnapshotBuild(pg.db, build.repo, STALE_MS), "nothing left to abandon").toBeNull();
    expect(await claimWarmSnapshotBuild(pg.db, build, randomUUID(), FIRST)).toMatchObject({ kind: "claimed" });
  });

  test("a claim made while the holder commits its build to ready settles on the ready build instead of starting a second", async () => {
    const build = plan();
    const holder = await reserve(build);
    const racing = createDatabase(database.url, 2);
    try {
      let commit = () => {};
      const committing = new Promise<void>((resolve) => (commit = resolve));
      let markedReady = () => {};
      const marked = new Promise<void>((resolve) => (markedReady = resolve));
      const holderCommit = racing.db.transaction(async (tx) => {
        await markWarmSnapshotReady(tx, holder, snapshot(1));
        markedReady();
        await committing;
      });
      await marked;

      const claim = claimWarmSnapshotBuild(pg.db, build, randomUUID(), FIRST);
      await untilWaitingOnLock(database.url);
      commit();
      await holderCommit;

      expect(await claim).toEqual({ kind: "settled" });
      const rows = await pg.db.select({ status: warmSnapshots.status }).from(warmSnapshots).where(eq(warmSnapshots.repo, build.repo));
      expect(rows.map((row) => row.status)).toEqual(["ready"]);
    } finally {
      await racing.end();
    }
  });

  test("the table refuses a building row without a lease, and a second building row for one repo", async () => {
    const build = plan();
    const row = (n: number) => ({ id: WarmSnapshotBuildId.parse(`warm_00000000-0000-0000-0000-00000000010${n}`), ...build });
    await expect(pg.db.insert(warmSnapshots).values(row(1)).execute()).rejects.toMatchObject({ cause: { constraint: "warm_snapshots_building_has_lease" } });
    await pg.db.insert(warmSnapshots).values({ ...row(2), leaseOwner: "a", heartbeatAt: new Date() });
    await expect(pg.db.insert(warmSnapshots).values({ ...row(3), leaseOwner: "b", heartbeatAt: new Date() }).execute()).rejects.toMatchObject({ cause: { constraint: "warm_snapshots_one_building" } });
  });
});
