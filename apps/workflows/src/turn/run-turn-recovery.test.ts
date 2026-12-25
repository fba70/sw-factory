import { setTimeout as sleep } from "node:timers/promises";
import { BaseSnapshotBuildId, RepoFullName, SandboxGroupId, SnapshotId } from "@factory/core";
import { claimJob, insertEvents, loadTurnProgress, otherLiveJobs, readStream, readyBaseSnapshot, schema, turnHead, turnIdOf } from "@factory/db";
import { turnRequested } from "@factory/events";
import { baseProvision, type SandboxApi } from "@factory/sandbox";
import { describeDb, GitHttpRepo, LocalSandboxApi, NO_LIMIT } from "@factory/testing";
import { expect, test } from "@factory/testing/test";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { noCrash } from "./crash";
import { runTurn } from "./run-turn";
import { seedReadyBaseSnapshot } from "../dev/seed-base-snapshot";
import { api, attemptFacts, audit, bundle, clean, Crash, eventsWithoutMessageParts, liveSandboxes, pg, run, type Scenario, scenario, setUpRunTurn, spawns, throwOnNthHit, TIMEOUT, untilReturns } from "./run-turn-harness";

describeDb("runTurn, revived or refused", () => {
  setUpRunTurn();

  const logOf = (s: Scenario) => `${api.root}/factory/turns/${s.claimed.turn}/events.jsonl`;
  async function untilDriverFinished(s: Scenario) {
    for (let i = 0; i < 400; i++) {
      if (existsSync(logOf(s)) && readFileSync(logOf(s), "utf8").includes('"type":"driver.finished"')) return;
      await sleep(25);
    }
    throw new Error("the driver did not finish");
  }

  test(
    "a run revived past the hard deadline after its driver finished ingests the whole log and ends with the driver's outcome",
    async () => {
      let now = Date.now();
      const s = await scenario({ clock: () => new Date(now), crash: throwOnNthHit("after-driver-start", 1).hook });
      await expect(runTurn(s.deps, s.claimed.turn, run("trn-first"))).rejects.toBeInstanceOf(Crash);
      await untilDriverFinished(s);
      now += 4 * 3_600_000;
      expect((await untilReturns(s.deps, s.claimed.turn)).result.outcome).toBe("done");
      expect((await audit(s)).failures).toEqual([]);
      expect(await eventsWithoutMessageParts(s.claimed)).toEqual((await clean()).shape);
    },
    TIMEOUT,
  );

  test(
    "a run revived past the hard deadline while its driver still runs ingests what it wrote and ends stopped_deadline with the driver gone",
    async () => {
      let now = Date.now();
      const s = await scenario({ clock: () => new Date(now), crash: throwOnNthHit("after-driver-start", 1).hook }, { agentDelayMs: 2_000 });
      await expect(runTurn(s.deps, s.claimed.turn, run("trn-first"))).rejects.toBeInstanceOf(Crash);
      now += 4 * 3_600_000;
      expect((await untilReturns(s.deps, s.claimed.turn)).result.outcome).toBe("stopped_deadline");
      expect(await turnHead(pg.db, s.claimed.turn), "the lines written so far were ingested").toBeGreaterThan(0);
      const { pid } = JSON.parse(readFileSync(`${api.root}/factory/turns/${s.claimed.turn}/owner.json`, "utf8")) as { pid: number };
      expect(() => process.kill(pid, 0), "the driver is gone").toThrow();
      expect((await audit(s)).failures).toEqual([]);
    },
    TIMEOUT,
  );

  test(
    "a run on a newer driver build installs its bundle before it starts and follows a turn an older build started",
    async () => {
      const s = await scenario({ crash: throwOnNthHit("after-driver-start", 1).hook }, { agentDelayMs: 20 });
      await expect(runTurn(s.deps, s.claimed.turn, run("trn-old-build"))).rejects.toBeInstanceOf(Crash);
      const newer = { ...s.deps, crash: noCrash, driver: { ...s.deps.driver, bundle: { ...bundle, sha12: "feedfacecafe" } } };
      expect((await runTurn(newer, s.claimed.turn, run("trn-new-build"))).outcome).toBe("done");
      expect(existsSync(`${api.root}/factory/driver/feedfacecafe/driver.mjs`)).toBe(true);
      expect((await audit(s)).failures).toEqual([]);
      expect(spawns(s), "one agent spawned").toBe(1);
    },
    TIMEOUT,
  );

  test(
    "a stored task too long to start ends the turn failed_start instead of leaving it pending",
    async () => {
      const s = await scenario();
      const job = s.claimed.job;
      const turn = turnIdOf(job, s.claimed.attempt, 2);
      await pg.db.transaction((tx) =>
        insertEvents(tx, `attempt:${job}#1`, [{ type: turnRequested, source: "test", payload: { turn_id: turn, n: 2, kind: "start", prompt: "x".repeat(16_000), model: null }, idempotencyKey: `turn-requested:${turn}` }]),
      );
      expect(await runTurn(s.deps, turn, run("trn-long"))).toEqual({ turnId: turn, outcome: "failed_start" });
      expect(await liveSandboxes(s), "the reactor, not runTurn, releases a failed turn's sandbox").toHaveLength(1);
      expect(s.deps.tasks.starts).toEqual([{ task: "advanceJob", key: `advanceJob:${job}:turn:${turn}` }]);
    },
    TIMEOUT,
  );

  test(
    "a turn that ends kicks the reactor of the oldest job waiting for a slot, keyed by the turn that freed it",
    async () => {
      const s = await scenario();
      const draft = { source: "dashboard", externalId: randomUUID(), task: "Wait for a slot", repo: RepoFullName.parse("acme/web"), claimedBy: "test" } as const;
      const queued = await claimJob(pg.db, draft, await otherLiveJobs(pg.db, null));
      expect(queued.turn).toBeNull();
      try {
        const max = await otherLiveJobs(pg.db, null);
        const result = await runTurn({ ...s.deps, maxRunning: max }, s.claimed.turn, run("trn-slot"));
        expect(result.outcome).toBe("done");
        expect(s.deps.tasks.starts.filter((start) => start.task === "advanceJob")).toEqual([
          { task: "advanceJob", key: `advanceJob:${s.claimed.job}:turn:${s.claimed.turn}` },
          { task: "advanceJob", key: `advanceJob:${queued.job}:slot:${s.claimed.turn}` },
        ]);
      } finally {
        expect((await claimJob(pg.db, draft, NO_LIMIT)).turn, "the queued job takes its slot even when this test fails, since every other test here expects no waiting job").not.toBeNull();
      }
    },
    TIMEOUT,
  );

  const refusing = (over: Partial<SandboxApi>) => Object.assign(Object.create(api) as LocalSandboxApi, over) as unknown as SandboxApi;
  const status = (statusCode: number) => Object.assign(new Error(`Platform answered ${statusCode}`), { statusCode });

  test(
    "a repo with no main branch ends the turn failed_start on the first attempt instead of failing every retry",
    async () => {
      const trunk = new GitHttpRepo("trunk-only", { "README.md": "x\n" }, { branch: "trunk" });
      try {
        const url = new URL(trunk.cloneUrl);
        url.username = "";
        url.password = "";
        const s = await scenario({ source: { mode: "clone", access: async () => ({ kind: "granted" }), mint: async () => ({ cloneUrl: url.toString(), token: trunk.token, revoke: async () => {} }) } });
        expect(await runTurn(s.deps, s.claimed.turn, run("trn-no-main"))).toEqual({ turnId: s.claimed.turn, outcome: "failed_start" });
        const [job] = await pg.db.select().from(schema.jobs).where(eq(schema.jobs.id, s.claimed.job));
        expect(job?.stage).toBe("failed");
      } finally {
        trunk.dispose();
      }
    },
    TIMEOUT,
  );

  test(
    "a sandbox create the platform refuses transiently is retried by the platform, and the last attempt ends the turn failed_start",
    async () => {
      const s = await scenario({}, { sandboxApi: refusing({ create: async () => Promise.reject(status(503)) }) });
      for (let n = 1; n <= 6; n++) await expect(runTurn(s.deps, s.claimed.turn, run(`trn-${n}`)), `attempt ${n}`).rejects.toThrow("Platform answered 503");
      expect((await loadTurnProgress(pg.db, s.claimed.turn)).turn.life.phase).toBe("pending");
      expect(await runTurn(s.deps, s.claimed.turn, run("trn-7", true))).toEqual({ turnId: s.claimed.turn, outcome: "failed_start" });
    },
    TIMEOUT,
  );

  test(
    "a ready base snapshot the platform no longer has ends the turn failed_start at once and retires the row",
    async () => {
      const group = SandboxGroupId.parse("sbg-deleted0000000000000");
      await seedReadyBaseSnapshot(pg, baseProvision().hash, group, "snp-deleted");
      const deleted = refusing({ create: async () => Promise.reject(status(400)), snapshots: { create: async () => ({}), delete: async () => {}, get: async () => Promise.reject(status(404)) } });
      const s = await scenario({ groupId: group }, { sandboxApi: deleted });
      expect(await runTurn(s.deps, s.claimed.turn, run("trn-deleted"))).toEqual({ turnId: s.claimed.turn, outcome: "failed_start" });
      expect(await readyBaseSnapshot(pg.db, baseProvision().hash, group), "retired, so the next build replaces it").toBeNull();
    },
    TIMEOUT,
  );

  test(
    "a ready base snapshot the platform reports failed ends the turn failed_start at once and retires the row",
    async () => {
      const group = SandboxGroupId.parse("sbg-failedsnap0000000000");
      await seedReadyBaseSnapshot(pg, baseProvision().hash, group, "snp-failed");
      const failed = refusing({
        create: async () => Promise.reject(status(400)),
        snapshots: { create: async () => ({}), delete: async () => {}, get: async () => ({ id: "snp-failed", sandboxGroupId: group, status: "failed" }) },
      });
      const s = await scenario({ groupId: group }, { sandboxApi: failed });
      expect(await runTurn(s.deps, s.claimed.turn, run("trn-failed"))).toEqual({ turnId: s.claimed.turn, outcome: "failed_start" });
      expect(await readyBaseSnapshot(pg.db, baseProvision().hash, group), "retired, so the next build replaces it").toBeNull();
    },
    TIMEOUT,
  );

  test(
    "a turn whose newest ready base snapshot the platform no longer has retires it and attaches from the next ready one",
    async () => {
      const group = SandboxGroupId.parse("sbg-fallthrough000000000");
      const older = await seedReadyBaseSnapshot(pg, baseProvision().hash, group, "snp-local");
      const newest = { snapshotId: SnapshotId.parse("snp-gonenewest") };
      await pg.db.insert(schema.baseSnapshots).values({
        id: BaseSnapshotBuildId.parse(`base_${randomUUID()}`),
        provisionHash: baseProvision().hash,
        sandboxGroupId: group,
        status: "ready",
        snapshotId: newest.snapshotId,
        finishedAt: sql`now() + interval '1 second'`,
      });
      const gone = refusing({
        create: async (input: Parameters<SandboxApi["create"]>[0]) => (input.snapshotId === newest.snapshotId ? Promise.reject(status(400)) : api.create(input)),
        snapshots: { create: async () => ({}), delete: async () => {}, get: async () => Promise.reject(status(404)) },
      });
      const s = await scenario({ groupId: group, crash: throwOnNthHit("after-attach", 1).hook }, { sandboxApi: gone });
      await expect(runTurn(s.deps, s.claimed.turn, run("trn-fallthrough"))).rejects.toBeInstanceOf(Crash);
      const attached = (await readStream(pg.db, `attempt:${s.claimed.job}#1`)).filter((e) => e.type === "sandbox.attached");
      expect(attached.map((e) => e.payload)).toMatchObject([{ snapshot_id: older.snapshotId }]);
      expect(await readyBaseSnapshot(pg.db, baseProvision().hash, group), "the newest is retired").toMatchObject({ id: older.id });
      expect(await liveSandboxes(s)).toHaveLength(1);
    },
    TIMEOUT,
  );

  test(
    "a ready base snapshot the platform still reports creating stays ready, and the create error goes back to the platform to retry",
    async () => {
      const group = SandboxGroupId.parse("sbg-creatingsnap00000000");
      const { id } = await seedReadyBaseSnapshot(pg, baseProvision().hash, group, "snp-creating");
      const creating = refusing({
        create: async () => Promise.reject(status(400)),
        snapshots: { create: async () => ({}), delete: async () => {}, get: async () => ({ id: "snp-creating", sandboxGroupId: group, status: "creating" }) },
      });
      const s = await scenario({ groupId: group }, { sandboxApi: creating });
      await expect(runTurn(s.deps, s.claimed.turn, run("trn-creating"))).rejects.toThrow("still being created");
      expect((await loadTurnProgress(pg.db, s.claimed.turn)).turn.life.phase).toBe("pending");
      expect(await readyBaseSnapshot(pg.db, baseProvision().hash, group)).toMatchObject({ id, snapshotId: "snp-creating" });
      expect(await runTurn(s.deps, s.claimed.turn, run("trn-creating-last", true))).toEqual({ turnId: s.claimed.turn, outcome: "failed_start" });
      expect(await readyBaseSnapshot(pg.db, baseProvision().hash, group), "the last attempt gives up without retiring it").toMatchObject({ id });
    },
    TIMEOUT,
  );

  test(
    "a deadline stop the sandbox won't take still ends the turn stopped_deadline at the hard deadline",
    async () => {
      let now = Date.now();
      const noControl = refusing({
        upload: async (id: string, path: string, data: string | Uint8Array) => (path.includes("/control/") ? Promise.reject(status(503)) : api.upload(id, path, data)),
      });
      const s = await scenario({ clock: () => new Date(now), crash: throwOnNthHit("after-driver-start", 1).hook }, { agentDelayMs: 2_000, sandboxApi: noControl });
      await expect(runTurn(s.deps, s.claimed.turn, run("trn-first"))).rejects.toBeInstanceOf(Crash);
      now += 4 * 3_600_000;
      expect((await untilReturns(s.deps, s.claimed.turn)).result.outcome).toBe("stopped_deadline");
    },
    TIMEOUT,
  );

  test(
    "a driver.finished line the ingester rejects ends the turn failed_protocol once the follower reaches it, not at the deadline",
    async () => {
      const s = await scenario({ crash: throwOnNthHit("after-driver-start", 1).hook });
      await expect(runTurn(s.deps, s.claimed.turn, run("trn-first"))).rejects.toBeInstanceOf(Crash);
      await untilDriverFinished(s);
      writeFileSync(logOf(s), readFileSync(logOf(s), "utf8").replace(/("type":"driver\.finished".*?"stop":)"[a-z_]+"/, '$1"bogus"'));
      expect((await untilReturns({ ...s.deps, crash: noCrash }, s.claimed.turn)).result.outcome).toBe("failed_protocol");
      const lines = await readStream(pg.db, `turn:${s.claimed.turn}`);
      expect(lines.at(-1)).toMatchObject({ type: "line.rejected", payload: { type: "driver.finished" } });
    },
    TIMEOUT,
  );

  test(
    "a last attempt that throws after openPr started records no pr.failed, and the retry records the run it started",
    async () => {
      const s = await scenario({ crash: throwOnNthHit("after-pr-start", 1).hook });
      await expect(runTurn(s.deps, s.claimed.turn, run("trn-last", true))).rejects.toBeInstanceOf(Crash);
      expect(await attemptFacts(s, "pr.failed"), "the started openPr is not settled as failed").toEqual([]);
      expect(await runTurn(s.deps, s.claimed.turn, run("trn-retry"))).toEqual({ turnId: s.claimed.turn, outcome: "done" });
      expect((await attemptFacts(s, "pr.dispatched")).map((e) => e.payload)).toMatchObject([{ run_id: "trn-1" }]);
      expect(s.deps.tasks.starts.map((start) => start.key)).toEqual([`openPr:${s.claimed.turn}`, `openPr:${s.claimed.turn}`, `advanceJob:${s.claimed.job}:turn:${s.claimed.turn}`]);
    },
    TIMEOUT,
  );

  test.each([true, false])(
    "an openPr start the platform refuses (last attempt: %p) records pr.failed open_failed once and settles the turn instead of rerunning it",
    async (last) => {
      const s = await scenario();
      let starts = 0;
      s.deps.tasks.start = async (task) => (task === "openPr" && starts++, Promise.reject(status(400)));
      expect(await runTurn(s.deps, s.claimed.turn, run("trn-refused", last))).toEqual({ turnId: s.claimed.turn, outcome: "done" });
      expect((await attemptFacts(s, "pr.failed")).map((e) => e.payload)).toMatchObject([{ reason: "open_failed" }]);
      expect(starts).toBe(1);
    },
    TIMEOUT,
  );
});
