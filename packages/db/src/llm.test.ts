import { RepoFullName, SandboxId, SnapshotId, type TurnId } from "@factory/core";
import type { AgentEvent, ParsedLine } from "@factory/events";
import { describeDb, freshDatabase, NO_LIMIT, started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { claimJob } from "./jobs";
import { pricedTurnUsd } from "./llm";
import { migrate } from "./migrate";
import { createDatabase, type Database } from "./pool";
import { seedRepo } from "./repos";
import { turns } from "./schema";
import { appendTurnLines } from "./turn-log";
import { endLostTurn, loadTurnProgress, recordTurnFact, turnCostUsd, type TurnFact } from "./turns";

describeDb("what a turn cost, on Postgres", () => {
  let database: TestDatabase;
  let pg: Database;
  const repo = RepoFullName.parse("acme/web");

  beforeAll(async () => {
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 6);
    await seedRepo(pg.db, repo);
  });
  afterAll(async () => {
    await pg?.end();
    await database?.drop();
  });

  type Credential = Extract<TurnFact, { kind: "turn_started" }>["credential"];
  async function runningTurn(harness: "claude" | "codex", credential: Credential): Promise<TurnId> {
    const { turn } = await claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "Create hello.txt", repo, claimedBy: "owner", harness }, NO_LIMIT).then(started);
    const sandboxId = SandboxId.parse("sbx-cost1");
    for (const fact of [
      { kind: "sandbox_reserved", name: "fx-cost", recipeHash: null },
      { kind: "sandbox_attached", name: "fx-cost", sandboxId, snapshotId: SnapshotId.parse("snp-cost1"), credential },
      { kind: "workspace_prepared", path: "/workspace/cost", baseSha: "c".repeat(40), mode: "scratch" },
      { kind: "turn_started", runId: "run-cost", sandboxId, deadline: new Date("2026-12-25T15:00:00Z"), credential },
    ] satisfies TurnFact[])
      expect(await recordTurnFact(pg.db, await loadTurnProgress(pg.db, turn), fact)).toBe("recorded");
    return turn;
  }

  type Models = NonNullable<Extract<AgentEvent, { type: "driver.finished" }>["payload"]["models"]>;
  const usage = (costUsd: number): AgentEvent => ({ type: "agent.usage", payload: { context_used: 1, context_size: 2, session_cost_usd: costUsd } });
  const finished = (models?: Models): AgentEvent => ({
    type: "driver.finished",
    payload: { stop: "end_turn", stopped_by: null, tokens: { input: 1, output: 1, cache_read: 0, cache_write: 0 }, ...(models && { models }), error: null },
  });
  const SOL: Models[number] = { model: "openai/gpt-6.2-sol", tokens: { input: 1_000_000, output: 100_000, cache_read: 2_000_000, cache_write: 400_000 } };
  const SOL_USD = 2 + 1 + 0.2 + 1;
  const costOf = async (turn: TurnId) => turnCostUsd(pg.db, await loadTurnProgress(pg.db, turn));
  const ingest = async (turn: TurnId, ...events: AgentEvent[]) => {
    const { job } = await loadTurnProgress(pg.db, turn);
    await pg.db.transaction((tx) => appendTurnLines(tx, { job: job.id, turn }, events.map((event, i): ParsedLine => ({ kind: "event", seq: i + 1, event }))));
  };

  test("a Codex turn on the gateway or on a key costs its tokens at list prices, summed over its models", async () => {
    for (const credential of ["gateway", "api_key"] as const) {
      const turn = await runningTurn("codex", credential);
      await ingest(turn, finished([SOL, { model: "gpt-6-luna", tokens: { input: 0, output: 1_000_000, cache_read: 0, cache_write: 0 } }]));
      expect(await costOf(turn), credential).toBeCloseTo(SOL_USD + 0.5, 9);
    }
  });

  test("a Claude turn costs what Claude Code reported, not the table's sum", async () => {
    const turn = await runningTurn("claude", "gateway");
    await ingest(turn, usage(0.0042), finished([{ model: "claude-opus-5-5", tokens: SOL.tokens }]));
    expect(await costOf(turn)).toBeCloseTo(0.0042, 9);
  });

  test("a subscription turn has no cost, whatever its agent reports", async () => {
    const turn = await runningTurn("codex", "subscription");
    await ingest(turn, usage(1), finished([SOL]));
    expect(await costOf(turn)).toBeNull();
  });

  test("a turn has no cost when its driver named no model, named one without a price, or never finished", async () => {
    const [bare, unpriced, lost] = [await runningTurn("codex", "gateway"), await runningTurn("codex", "gateway"), await runningTurn("codex", "gateway")];
    await ingest(bare, finished());
    await ingest(unpriced, finished([SOL, { ...SOL, model: "openai/gpt-99" }]));
    for (const turn of [bare, unpriced, lost]) {
      expect(await pricedTurnUsd(pg.db, turn)).toBeNull();
      expect(await costOf(turn)).toBeNull();
    }
  });

  test("a lost turn whose driver finished records its cost with turn.ended", async () => {
    const turn = await runningTurn("codex", "gateway");
    await ingest(turn, finished([SOL]));
    await endLostTurn(pg.db, turn);
    const [row] = await pg.db.select({ outcome: turns.outcome, costUsd: turns.costUsd }).from(turns).where(eq(turns.id, turn));
    expect(row?.outcome).toBe("done");
    expect(row?.costUsd).toBeCloseTo(SOL_USD, 9);
  });
});
