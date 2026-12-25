import { actorOf, CommandId, RepoFullName, SandboxId, type TurnId } from "@factory/core";
import { commandRequested, prDispatched } from "@factory/events";
import { describeDb, freshDatabase, NO_LIMIT, started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { randomUUID } from "node:crypto";
import { recordCommandFact } from "./commands";
import { claimJob } from "./jobs";
import { migrate } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { loadPrHandoff, recordPrResult } from "./pr";
import { seedRepo } from "./repos";
import { insertEvents } from "./store";
import { attemptStream } from "./streams";
import { idleSandboxes } from "./sweep";
import { loadTurnProgress, recordTurnFact, type TurnFact } from "./turns";

const repo = RepoFullName.parse("acme/web");

describeDb("idleSandboxes on Postgres", () => {
  let database: TestDatabase;
  let pg: Database;

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 2);
    await seedRepo(pg.db, repo);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  const record = async (turn: TurnId, ...facts: TurnFact[]) => {
    for (const fact of facts) await recordTurnFact(pg.db, await loadTurnProgress(pg.db, turn), fact);
  };

  async function attached() {
    const sandboxId = SandboxId.parse(`fx-idle-${randomUUID().slice(0, 8)}`);
    const c = await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "Say the word", repo, claimedBy: "owner" }, NO_LIMIT).then(started);
    await record(c.turn, { kind: "sandbox_reserved", name: "fx-idle", recipeHash: null }, { kind: "sandbox_attached", name: "fx-idle", sandboxId, snapshotId: null, credential: "gateway" });
    return { ...c, sandboxId };
  }
  const start = (turn: TurnId, sandboxId: SandboxId) =>
    record(turn, { kind: "workspace_prepared", path: "/workspace/idle", baseSha: "c".repeat(40), mode: "clone" }, { kind: "turn_started", runId: "run-1", sandboxId, deadline: new Date(Date.now() + 60_000), credential: "gateway" });
  const end = (turn: TurnId) => record(turn, { kind: "turn_ended", outcome: "done", lastSeq: 0, costUsd: null });
  const idle = async (id: SandboxId) => (await idleSandboxes(pg.db, [id])).length === 1;

  test("a job's sandbox is busy while its turn is pending or runs, and idle once the turn ends", async () => {
    const { turn, sandboxId } = await attached();
    expect(await idle(sandboxId), "attached for a turn that has not started").toBe(false);
    await start(turn, sandboxId);
    expect(await idle(sandboxId)).toBe(false);
    await end(turn);
    expect(await idle(sandboxId)).toBe(true);
  });

  test("a PR on its way keeps the sandbox busy until its result is recorded, seen from inside the same transaction", async () => {
    const { job, attempt, turn, sandboxId } = await attached();
    await start(turn, sandboxId);
    await end(turn);
    await pg.db.transaction((tx) => insertEvents(tx, attemptStream(job, attempt), [{ type: prDispatched, source: "workflows", payload: { turn_id: turn, request_seq: 1, run_id: "run-pr" } }]));
    expect(await idle(sandboxId)).toBe(false);
    await recordPrResult(pg.db, await loadPrHandoff(pg.db, { job, attempt, turn, requestSeq: null }), { kind: "failed", reason: "not_installed", detail: "install the App" }, "run-pr");
    expect(await pg.db.transaction((tx) => idleSandboxes(tx, [sandboxId]))).toEqual([sandboxId]);
  });

  test("a command keeps the sandbox busy from its request to its end", async () => {
    const { job, attempt, turn, sandboxId } = await attached();
    await start(turn, sandboxId);
    await end(turn);
    const id = CommandId.parse(`cmd_${"a".repeat(24)}`);
    await pg.db.transaction((tx) => insertEvents(tx, attemptStream(job, attempt), [{ type: commandRequested, source: "web", payload: { id, text: "npm test", by: actorOf("owner-1"), request_id: randomUUID() } }]));
    expect(await idle(sandboxId)).toBe(false);
    await recordCommandFact(pg.db, { job, attempt, id }, { kind: "started", runId: "run-c" });
    expect(await idle(sandboxId)).toBe(false);
    await recordCommandFact(pg.db, { job, attempt, id }, { kind: "ended", outcome: "ok", exitCode: 0, bytes: 0, truncated: false });
    expect(await idle(sandboxId)).toBe(true);
  });

  test("a sandbox no attempt holds is never named, nor is one that was not asked about", async () => {
    const { turn, sandboxId } = await attached();
    await start(turn, sandboxId);
    await end(turn);
    expect(await idleSandboxes(pg.db, [])).toEqual([]);
    expect(await idleSandboxes(pg.db, [SandboxId.parse("warm-builder")])).toEqual([]);
  });
});
