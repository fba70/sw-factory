import { setTimeout as sleep } from "node:timers/promises";
import type { TurnId } from "@factory/core";
import { admitLlmCall, attemptStream, llmTurnToken, loadTurnProgress, readStream, recordIntent, requestTurn, schema, settleLlmCall } from "@factory/db";
import { spentAuth, StoredTurnInput, TurnInput, turnPaths } from "@factory/driver/host";
import { baseProvision, type SandboxApi } from "@factory/sandbox";
import { describeDb, LocalSandboxApi, NO_LIMIT } from "@factory/testing";
import { expect, test } from "@factory/testing/test";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { smokeFollowUp } from "../ops/follow-up";
import { type CrashHook, noCrash } from "./crash";
import type { TurnDeps } from "./deps";
import { runTurn } from "./run-turn";
import { api, audit, clean, Crash, eventsWithoutMessageParts, liveSandboxes, LLM_KEY, OWNER, pg, run, scenario, settleScratchPr, setUpRunTurn, spawns, throwOnNthHit, TIMEOUT, untilReturns } from "./run-turn-harness";

describeDb("runTurn against Postgres, a local sandbox and the real driver", () => {
  setUpRunTurn();

  test(
    "a clean run stores every line once, moves the stage per report, and dispatches openPr",
    async () => {
      const { s, created, result, shape: events } = await clean();
      expect(result).toEqual({ turnId: s.claimed.turn, outcome: "done" });
      const report = await audit(s);
      expect(report.failures).toEqual([]);
      expect(report.reports.map((r) => r.stage)).toEqual(["implementing", "verifying"]);
      expect(report.jobStage).toBe("verifying");
      expect(created).toBe(1);
      expect(spawns(s)).toBe(1);
      expect(s.deps.tasks.starts).toEqual([
        { task: "openPr", key: `openPr:${s.claimed.turn}` },
        { task: "advanceJob", key: `advanceJob:${s.claimed.job}:turn:${s.claimed.turn}` },
      ]);
      expect(events.filter((line) => line.startsWith("attempt"))).toEqual([
        "attempt 1 attempt.started",
        "attempt 2 turn.requested",
        "attempt 3 sandbox.reserved",
        "attempt 4 sandbox.attached",
        "attempt 5 workspace.prepared",
        "attempt 6 turn.started",
        "attempt 7 turn.ended",
        "attempt 8 pr.dispatched",
      ]);
      const reserved = (await readStream(pg.db, attemptStream(s.claimed.job, s.claimed.attempt))).find((e) => e.type === "sandbox.reserved");
      expect(reserved?.payload, "a repo with no recipe writes the reservation a reader older than recipes parses").toEqual({ name: expect.any(String) });
    },
    TIMEOUT,
  );

  test(
    "inputOf for turn 2 carries turn 1's session id, with equal bytes across calls after attempts.session_id changed",
    async () => {
      const logged: unknown[] = [];
      const s = await scenario({ log: (what, fields) => void (what === "turn input" && logged.push(fields)) });
      expect((await runTurn(s.deps, s.claimed.turn, run("trn-t1"))).outcome).toBe("done");
      await settleScratchPr(s.claimed);
      const [first] = await pg.db.select({ sessionId: schema.turns.sessionId }).from(schema.turns).where(eq(schema.turns.id, s.claimed.turn));
      expect(first?.sessionId).toBeString();
      const p = await loadTurnProgress(pg.db, s.claimed.turn);
      const followUp = { kind: "steer", cause: { kind: "follow_up", after: s.claimed.turn }, prompt: "what was the word?", model: null, resume: "previous" } as const;
      const requested = await pg.db.transaction((tx) => requestTurn(tx, { job: p.job, attempt: { n: p.attempt, version: p.attemptVersion } }, followUp, NO_LIMIT));
      if (requested.kind !== "requested") throw new Error(`expected requested, got ${requested.kind}`);
      const inputFile = turnPaths(`${api.root}/factory`, requested.turn).input;
      const overwriteAttemptSession = (id: string) => pg.db.update(schema.attempts).set({ sessionId: id }).where(eq(schema.attempts.job, s.claimed.job));

      const bytes: string[] = [];
      for (const session of ["sess-overwritten-1", "sess-overwritten-2"]) {
        await overwriteAttemptSession(session);
        const { hook, fired } = throwOnNthHit("after-input", 1);
        await expect(runTurn({ ...s.deps, crash: hook }, requested.turn, run(`trn-t2-${session}`))).rejects.toBeInstanceOf(Crash);
        expect(fired()).toBe(true);
        bytes.push(readFileSync(inputFile, "utf8"));
      }
      expect(TurnInput.parse(JSON.parse(bytes[0]!)).resume).toEqual({ session_id: first!.sessionId! });
      expect(bytes[1]).toBe(bytes[0]!);
      const hashes = logged.slice(1).map((fields) => (fields as Record<string, unknown>)["input.sha256"]);
      expect(hashes).toEqual([createHash("sha256").update(bytes[0]!).digest("hex"), createHash("sha256").update(bytes[0]!).digest("hex")]);
    },
    TIMEOUT,
  );

  test(
    "smokeFollowUp requests turn 2 once, dispatches it, and turn 2 starts in turn 1's sandbox and workspace",
    async () => {
      const s = await scenario();
      expect((await runTurn(s.deps, s.claimed.turn, run("trn-f1"))).outcome).toBe("done");
      await settleScratchPr(s.claimed);
      const input = { turn: s.claimed.turn, prompt: "what was the word?" };
      const [first, second] = await Promise.all([smokeFollowUp(pg.db, s.deps.tasks, input, NO_LIMIT), smokeFollowUp(pg.db, s.deps.tasks, input, NO_LIMIT)]);
      const requested = [first, second].find((r) => r.kind === "requested");
      if (!requested || requested.kind !== "requested") throw new Error("expected one requested follow-up");
      expect([first, second].find((r) => r !== requested)).toMatchObject({ kind: "already", turn: requested.turn });
      expect(new Set(s.deps.tasks.starts.filter((st) => st.task === "runTurn").map((st) => st.key))).toEqual(new Set([`runTurn:${requested.turn}:1`]));
      const { hook } = throwOnNthHit("after-turn-started", 1);
      await expect(runTurn({ ...s.deps, crash: hook }, requested.turn, run("trn-f2"))).rejects.toBeInstanceOf(Crash);
      const facts = await readStream(pg.db, attemptStream(s.claimed.job, s.claimed.attempt));
      const sandboxFacts = facts.filter((e) => ["sandbox.reserved", "sandbox.attached", "workspace.prepared"].includes(e.type));
      expect(sandboxFacts.map((e) => e.type)).toEqual(["sandbox.reserved", "sandbox.attached", "workspace.prepared"]);
      const started = facts.filter((e) => e.type === "turn.started").map((e) => e.payload as { turn_id: string; sandbox_id: string });
      expect(started.map((e) => e.turn_id)).toEqual([s.claimed.turn, requested.turn]);
      expect(started[1]?.sandbox_id).toBe(started[0]!.sandbox_id);
    },
    TIMEOUT,
  );

  test(
    "smokeFollowUp dispatches a follow-up an earlier call requested but never dispatched",
    async () => {
      const s = await scenario();
      expect((await runTurn(s.deps, s.claimed.turn, run("trn-r1"))).outcome).toBe("done");
      await settleScratchPr(s.claimed);
      const p = await loadTurnProgress(pg.db, s.claimed.turn);
      const request = { kind: "steer", cause: { kind: "follow_up", after: s.claimed.turn }, prompt: "what was the word?", model: null, resume: "previous" } as const;
      const stranded = await pg.db.transaction((tx) => requestTurn(tx, { job: p.job, attempt: { n: p.attempt, version: p.attemptVersion } }, request, NO_LIMIT));
      if (stranded.kind !== "requested") throw new Error(`expected requested, got ${stranded.kind}`);
      expect(await smokeFollowUp(pg.db, s.deps.tasks, { turn: s.claimed.turn, prompt: "what was the word?" }, NO_LIMIT)).toMatchObject({ kind: "already", turn: stranded.turn, runId: expect.any(String) });
      expect(s.deps.tasks.starts.filter((st) => st.task === "runTurn")).toEqual([{ task: "runTurn", key: `runTurn:${stranded.turn}:1` }]);
    },
    TIMEOUT,
  );

  test(
    "the agent gets this turn's proxy token, and turn.ended carries the proxy's measured cost, not the agent's",
    async () => {
      const crash: CrashHook = async (at) => {
        if (at !== "after-finished-ingested" || (await pg.db.select().from(schema.llmCalls).where(eq(schema.llmCalls.turnId, s.claimed.turn))).length) return;
        const call = { id: randomUUID(), turn: s.claimed.turn, endpoint: "messages", model: "claude-opus-5-5", reserveNanoUsd: 10, now: new Date() } as const;
        expect(await admitLlmCall(pg.db, call)).toEqual({ kind: "admitted" });
        await settleLlmCall(pg.db, call.id, { usage: null, costNanoUsd: 2_500_000, end: "complete", upstreamStatus: 200, now: new Date() });
      };
      const s = await scenario({ crash });
      expect((await runTurn(s.deps, s.claimed.turn, run("trn-llm"))).outcome).toBe("done");
      const input = StoredTurnInput.parse(JSON.parse(readFileSync(turnPaths(`${api.root}/factory`, s.claimed.turn).input, "utf8")));
      expect({ harness: input.harness, auth: input.auth }).toEqual({ harness: "claude", auth: spentAuth({ kind: "proxy", base_url: "https://factory.test/api/llm", token: llmTurnToken(LLM_KEY, s.claimed.turn) }) });
      const ended = (await readStream(pg.db, attemptStream(s.claimed.job, s.claimed.attempt))).find((e) => e.type === "turn.ended");
      const agentReported = (await pg.db.select().from(schema.turns).where(eq(schema.turns.id, s.claimed.turn)))[0]?.sessionCostUsd;
      expect(agentReported).not.toBe(0.0025);
      expect(ended?.payload).toMatchObject({ cost_usd: 0.0025 });
    },
    TIMEOUT,
  );

  test(
    "a call that arrives after turn.ended's cost is summed but before it commits is refused, so the cost holds every admitted call",
    async () => {
      const llmCall = (turn: TurnId) => ({ id: randomUUID(), turn, endpoint: "messages", model: "claude-opus-5-5", reserveNanoUsd: 10, now: new Date() }) as const;
      const blockedOnTurns = async () => {
        for (;;) {
          const { rows } = await pg.pool.query<{ n: number }>(`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
          if (rows[0]?.n) return;
          await sleep(10);
        }
      };
      let late: Promise<Awaited<ReturnType<typeof admitLlmCall>>> | undefined;
      const crash: CrashHook = async (at) => {
        if (at !== "after-finished-ingested" || late) return;
        const early = llmCall(s.claimed.turn);
        expect(await admitLlmCall(pg.db, early)).toEqual({ kind: "admitted" });
        await settleLlmCall(pg.db, early.id, { usage: null, costNanoUsd: 2_500_000, end: "complete", upstreamStatus: 200, now: new Date() });
        const holder = await pg.pool.connect();
        await holder.query("begin");
        await holder.query("lock table turns in share mode");
        late = (async () => {
          try {
            await blockedOnTurns();
            const call = llmCall(s.claimed.turn);
            const admission = await admitLlmCall(pg.db, call);
            if (admission.kind === "admitted") await settleLlmCall(pg.db, call.id, { usage: null, costNanoUsd: 1_000_000, end: "complete", upstreamStatus: 200, now: new Date() });
            return admission;
          } finally {
            await holder.query("commit");
            holder.release();
          }
        })();
      };
      const s = await scenario({ crash });
      expect((await runTurn(s.deps, s.claimed.turn, run("trn-llm-late"))).outcome).toBe("done");
      expect(await late, "a call after the cost was summed").toEqual({ kind: "refused", reason: "not_running" });
      const ended = (await readStream(pg.db, attemptStream(s.claimed.job, s.claimed.attempt))).find((e) => e.type === "turn.ended");
      const [ledger] = await pg.pool.query<{ nano: string }>(`select sum(cost_nano_usd)::text as nano from llm_calls where turn_id = $1`, [s.claimed.turn]).then((r) => r.rows);
      expect(ended?.payload).toMatchObject({ cost_usd: 0.0025 });
      expect(ledger?.nano, "turn.ended's cost is the whole ledger").toBe("2500000");
    },
    TIMEOUT,
  );

  test(
    "a zombie and its retry running at once both return done, with the clean run's events",
    async () => {
      const s = await scenario();
      const [a, b] = await Promise.all([runTurn(s.deps, s.claimed.turn, run("trn-zombie")), runTurn(s.deps, s.claimed.turn, run("trn-retry"))]);
      expect([a.outcome, b.outcome]).toEqual(["done", "done"]);
      expect(await eventsWithoutMessageParts(s.claimed)).toEqual((await clean()).shape);
      expect((await audit(s)).failures).toEqual([]);
      expect(await liveSandboxes(s)).toHaveLength(1);
      expect(spawns(s)).toBe(1);
    },
    TIMEOUT,
  );

  test(
    "two runs that both create a sandbox attach one and terminate the other",
    async () => {
      let listed = 0;
      const { promise: bothListed, resolve } = Promise.withResolvers<void>();
      const racing = Object.create(api) as LocalSandboxApi;
      racing.list = async (input) => {
        const seen = await api.list(input);
        if (++listed <= 2) {
          if (listed === 2) resolve();
          await bothListed;
        }
        return seen;
      };
      const s = await scenario({}, { sandboxApi: racing as unknown as SandboxApi });
      const created = api.created.length;
      await Promise.all([runTurn(s.deps, s.claimed.turn, run("trn-a")), runTurn(s.deps, s.claimed.turn, run("trn-b"))]);
      expect(api.created.length - created, "both runs created one").toBe(2);
      const facts = await readStream(pg.db, `attempt:${s.claimed.job}#1`);
      expect(facts.filter((f) => f.type === "sandbox.attached")).toHaveLength(1);
      expect(await liveSandboxes(s), "the loser terminated its own").toHaveLength(1);
      expect((await audit(s)).failures).toEqual([]);
    },
    TIMEOUT,
  );

  test.each(["failed_github_not_installed", "failed_no_github_app"] as const)(
    "a repo the GitHub App can't reach ends the turn %s before any sandbox exists, and fails the job once",
    async (outcome) => {
      let asked = 0;
      const s = await scenario({
        source: {
          mode: "clone",
          access: async () => {
            asked++;
            return { kind: "blocked", outcome };
          },
          mint: () => Promise.reject(new Error("a blocked repo mints nothing")),
        },
      });
      const created = api.created.length;
      expect(await runTurn(s.deps, s.claimed.turn, run("trn-blocked"))).toEqual({ turnId: s.claimed.turn, outcome });
      expect(await runTurn(s.deps, s.claimed.turn, run("trn-blocked-retry"))).toEqual({ turnId: s.claimed.turn, outcome });
      expect(asked, "a retry of an ended turn asks nothing").toBe(1);
      expect(api.created.length - created, "no sandbox").toBe(0);
      const [job] = await pg.db.select().from(schema.jobs).where(eq(schema.jobs.id, s.claimed.job));
      expect(job).toMatchObject({ stage: "failed", stageEventId: `turn_failed:${s.claimed.turn}` });
      const kick = { task: "advanceJob", key: `advanceJob:${s.claimed.job}:turn:${s.claimed.turn}` };
      expect(s.deps.tasks.starts, "each run kicks the reactor under one key, and starts nothing else").toEqual([kick, kick]);
    },
    TIMEOUT,
  );

  test(
    "a turn that ends done after its job was stopped starts no openPr",
    async () => {
      const s = await scenario({
        crash: async (point) => {
          if (point === "after-turn-ended") await recordIntent(pg.db, OWNER, s.claimed.job, { kind: "stop", requestId: randomUUID(), reason: "owner" });
        },
      });
      expect(await runTurn(s.deps, s.claimed.turn, run("trn-stopped"))).toEqual({ turnId: s.claimed.turn, outcome: "done" });
      expect(s.deps.tasks.starts.filter((start) => start.task === "openPr"), "no new effect after a stop").toEqual([]);
      expect((await readStream(pg.db, attemptStream(s.claimed.job, s.claimed.attempt))).filter((e) => e.type === "pr.dispatched")).toEqual([]);
    },
    TIMEOUT,
  );

  test(
    "a driver killed mid-turn ends the turn failed_lost, fails the job with turn_failed, and reaps",
    async () => {
      let killed = false;
      const s = await scenario(
        {
          crash: (point) => {
            if (point !== "ingest-after-commit" || killed) return;
            killed = true;
            const owner = JSON.parse(readFileSync(`${api.root}/factory/turns/${s.claimed.turn}/owner.json`, "utf8")) as { pid: number };
            process.kill(owner.pid, "SIGKILL");
          },
        },
        { agentDelayMs: 50 },
      );
      expect(await runTurn(s.deps, s.claimed.turn, run("trn-lost"))).toEqual({ turnId: s.claimed.turn, outcome: "failed_lost" });
      expect(killed).toBe(true);
      const [job] = await pg.db.select().from(schema.jobs).where(eq(schema.jobs.id, s.claimed.job));
      expect(job).toMatchObject({ stage: "failed", stageEventId: `turn_failed:${s.claimed.turn}` });
      expect(api.execs.filter((command) => command.includes(` 'reap' '${s.claimed.turn}'`)), "the agent group was reaped").toHaveLength(1);
      const report = await audit(s);
      expect(report.failures).toEqual([]);
      expect(report.types["driver.finished"]).toBeUndefined();
      expect(s.deps.tasks.starts.filter((start) => start.task === "openPr"), "a failed turn opens no PR").toEqual([]);
    },
    TIMEOUT,
  );

  test(
    "a retry past the stored deadline stops the turn stopped_deadline; it never gets a fresh deadline",
    async () => {
      let now = Date.now();
      const crash = throwOnNthHit("after-driver-start", 1);
      const s = await scenario(
        {
          clock: () => new Date(now),
          crash: crash.hook,
        },
        { agentDelayMs: 100 },
      );
      const first = runTurn(s.deps, s.claimed.turn, run("trn-first"));
      await expect(first).rejects.toBeInstanceOf(Crash);
      now += 3 * 3_600_000 + 1_000;
      expect((await untilReturns(s.deps, s.claimed.turn)).result.outcome).toBe("stopped_deadline");
      const lines = await readStream(pg.db, `turn:${s.claimed.turn}`);
      expect(lines.filter((l) => l.type === "control.received").map((l) => l.payload)).toEqual([{ control_id: "deadline", control: "stop" }]);
      expect(lines.at(-1)).toMatchObject({ type: "driver.finished", payload: { stop: "stopped", stopped_by: "deadline" } });
      const [job] = await pg.db.select().from(schema.jobs).where(eq(schema.jobs.id, s.claimed.job));
      expect(job?.stage).toBe("failed");
    },
    TIMEOUT,
  );

  test(
    "a follow exec dropped after every chunk reattaches from the head, and the stream equals the log",
    async () => {
      const dropping = Object.create(api) as LocalSandboxApi;
      let drops = 0;
      dropping.exec = async (id, command, owner, signal) => {
        const events = await api.exec(id, command, owner, signal);
        if (!command.includes(" 'follow' ")) return events;
        return (async function* () {
          for await (const event of events) {
            yield event;
            if (event.type === "output" && event.stream === "stdout") {
              drops++;
              throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
            }
          }
        })();
      };
      const s = await scenario({}, { sandboxApi: dropping as unknown as SandboxApi, agentDelayMs: 30 });
      expect((await runTurn(s.deps, s.claimed.turn, run("trn-drops"))).outcome).toBe("done");
      expect(drops).toBeGreaterThan(3);
      expect((await audit(s)).failures).toEqual([]);
      expect(await eventsWithoutMessageParts(s.claimed)).toEqual((await clean()).shape);
    },
    TIMEOUT,
  );

  test(
    "dropped execs at the reattach of a live driver fail the attempt for the platform to retry, and never end the turn or reap its driver",
    async () => {
      const flaky = Object.create(api) as LocalSandboxApi;
      let dropping = false;
      let dropped = 0;
      flaky.exec = async (id, command, owner, signal) => {
        if (dropping && command.includes(" 'start' ") && dropped < 5) {
          dropped++;
          throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
        }
        return api.exec(id, command, owner, signal);
      };
      const s = await scenario({ crash: throwOnNthHit("after-driver-start", 1).hook }, { agentDelayMs: 20, sandboxApi: flaky as unknown as SandboxApi });
      await expect(runTurn(s.deps, s.claimed.turn, run("trn-first"))).rejects.toBeInstanceOf(Crash);
      dropping = true;
      const retried = { ...s.deps, crash: noCrash };
      for (let n = 1; n <= 5; n++) await expect(runTurn(retried, s.claimed.turn, run(`trn-retry-${n}`)), `attempt ${n}`).rejects.toThrow("socket hang up");
      expect((await loadTurnProgress(pg.db, s.claimed.turn)).turn.life.phase, "still running").toBe("running");
      expect((await runTurn(retried, s.claimed.turn, run("trn-retry-6"))).outcome).toBe("done");
      expect(dropped).toBe(5);
      expect(spawns(s), "one agent, never reaped and restarted").toBe(1);
      expect((await audit(s)).failures).toEqual([]);
    },
    TIMEOUT,
  );

  test(
    "without a ready base snapshot the turn ends failed_start and creates nothing",
    async () => {
      const s = await scenario({ provisionHash: baseProvision().hash.replace(/^./, (c) => (c === "0" ? "1" : "0")) as TurnDeps["provisionHash"] });
      const created = api.created.length;
      expect((await runTurn(s.deps, s.claimed.turn, run("trn-none"))).outcome).toBe("failed_start");
      expect(api.created.length).toBe(created);
      const [turn] = await pg.db.select().from(schema.turns).where(eq(schema.turns.id, s.claimed.turn));
      expect(turn).toMatchObject({ state: "failed", outcome: "failed_start" });
    },
    TIMEOUT,
  );

  test(
    "a revived turn whose sandbox is gone ends failed_sandbox on the first run, after one exec",
    async () => {
      const counting = Object.create(api) as LocalSandboxApi;
      let execs = 0;
      counting.exec = async (id, command, owner, signal) => {
        execs++;
        return api.exec(id, command, owner, signal);
      };
      const s = await scenario({ crash: throwOnNthHit("after-turn-started", 1).hook }, { sandboxApi: counting as unknown as SandboxApi });
      await expect(runTurn(s.deps, s.claimed.turn, run("trn-first"))).rejects.toBeInstanceOf(Crash);
      const p = await loadTurnProgress(pg.db, s.claimed.turn);
      if (p.sandbox.state !== "attached") throw new Error("no sandbox attached");
      await api.terminate(p.sandbox.sandboxId);
      execs = 0;
      expect(await runTurn(s.deps, s.claimed.turn, run("trn-revived"))).toEqual({ turnId: s.claimed.turn, outcome: "failed_sandbox" });
      expect(execs, "no retry against a gone sandbox").toBe(1);
      const [job] = await pg.db.select().from(schema.jobs).where(eq(schema.jobs.id, s.claimed.job));
      expect(job?.stage).toBe("failed");
    },
    TIMEOUT,
  );

  test(
    "a sandbox that vanishes before the reap of a lost driver still ends the turn failed_lost instead of failing every retry",
    async () => {
      const vanishing = Object.create(api) as LocalSandboxApi;
      vanishing.exec = async (id, command, owner, signal) => {
        if (command.includes(" 'reap' ")) await api.terminate(id);
        return api.exec(id, command, owner, signal);
      };
      let killed = false;
      const s = await scenario(
        {
          crash: (point) => {
            if (point !== "ingest-after-commit" || killed) return;
            killed = true;
            const owner = JSON.parse(readFileSync(`${api.root}/factory/turns/${s.claimed.turn}/owner.json`, "utf8")) as { pid: number };
            process.kill(owner.pid, "SIGKILL");
          },
        },
        { agentDelayMs: 50, sandboxApi: vanishing as unknown as SandboxApi },
      );
      const result = await runTurn(s.deps, s.claimed.turn, run("trn-vanished"));
      const { pgid } = JSON.parse(readFileSync(`${api.root}/factory/turns/${s.claimed.turn}/agent.pid`, "utf8")) as { pgid: number };
      try {
        process.kill(-pgid, "SIGKILL");
      } catch {
        // The orphaned agent has already read the end of its input and gone.
      }
      expect(result).toEqual({ turnId: s.claimed.turn, outcome: "failed_lost" });
    },
    TIMEOUT,
  );
});
