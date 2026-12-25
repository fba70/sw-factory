import { type Recipe, RepoFullName } from "@factory/core";
import { attemptStream, loadTurnProgress, readStream, recordRecipeRead, requestTurn, seedRepo } from "@factory/db";
import { StoredTurnInput, turnPaths } from "@factory/driver/host";
import type { SandboxApi } from "@factory/sandbox";
import { describeDb, type LocalSandboxApi, NO_LIMIT } from "@factory/testing";
import { beforeAll, expect, test } from "@factory/testing/test";
import { existsSync, readFileSync } from "node:fs";
import { driveSlices, noTime } from "../slice-harness";
import { type CrashPoint, noCrash } from "./crash";
import type { TurnDeps } from "./deps";
import { runTurn as runTurnSlice } from "./run-turn";
import { api, attemptFacts, audit, clean, Crash, eventsWithoutMessageParts, liveSandboxes, pg, run, runTurn, type Scenario, scenario, settleScratchPr, setUpRunTurn, spawns, throwOnNthHit, TIMEOUT, untilReturns } from "./run-turn-harness";

describeDb("runTurn over many slices", () => {
  setUpRunTurn();

  const RECIPES = {
    setup: { setup: ["sleep 0.4", "pwd >> ../setup-ran-$(basename \"$PWD\")"], checks: {} },
    starts: { setup: ["true"], start: ["echo started >> ../started-$(basename \"$PWD\"); (exec perl -e 'sleep 60' served-$(basename \"$PWD\")) &"], checks: {} },
    failsToStart: { setup: ["true"], start: ["echo 'port 3000 is taken'; exit 1"], checks: {} },
  } satisfies Record<string, Recipe>;
  const repoOf = (name: keyof typeof RECIPES) => RepoFullName.parse(`acme/slices-${name}`);

  beforeAll(async () => {
    for (const name of Object.keys(RECIPES) as (keyof typeof RECIPES)[]) {
      await seedRepo(pg.db, repoOf(name));
      await recordRecipeRead(pg.db, repoOf(name), "f".repeat(40), { kind: "ok", recipe: RECIPES[name] }, new Date(), null);
    }
  });

  /** The local sandbox with its stops counted. */
  function stoppable() {
    const stops: string[] = [];
    const counted = Object.assign(Object.create(api) as LocalSandboxApi, { stop: async (id: string) => void stops.push(id) });
    return { stops, sandboxApi: counted as unknown as SandboxApi };
  }

  const inputOf = (turn: string) => StoredTurnInput.parse(JSON.parse(readFileSync(turnPaths(`${api.root}/factory`, turn as never).input, "utf8")));
  const keyOf = async (s: Scenario) => (await loadTurnProgress(pg.db, s.claimed.turn)).job.key;
  const linesOf = (path: string) => (existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : []);

  test(
    "a turn whose every slice ends at the first safe point ends as a turn in one go: same events, one sandbox, one agent, and nothing cleaned up in between",
    async () => {
      const { stops, sandboxApi } = stoppable();
      const s = await scenario({ slice: noTime }, { sandboxApi, agentDelayMs: 40 });
      const created = api.created.length;
      const reaps = () => api.execs.filter((command) => command.includes(` 'reap' '${s.claimed.turn}'`)).length;
      let slices = 0;
      const result = await driveSlices(async () => {
        const end = await runTurnSlice(s.deps, s.claimed.turn, run("trn-slices"));
        slices++;
        if (end.kind === "continue") {
          expect({ stops: stops.length, reaps: reaps(), kicks: s.deps.tasks.starts.filter((start) => start.task === "advanceJob").length }, "a pause is not an end").toEqual({ stops: 0, reaps: 0, kicks: 0 });
        }
        return end;
      });
      expect(result).toEqual({ turnId: s.claimed.turn, outcome: "done" });
      expect(slices, "a slice per step at least").toBeGreaterThan(6);
      expect(api.created.length - created).toBe(1);
      expect(spawns(s)).toBe(1);
      expect(await eventsWithoutMessageParts(s.claimed)).toEqual((await clean()).shape);
      expect((await audit(s)).failures).toEqual([]);
      expect(stops, "the PR still needs the sandbox").toEqual([]);
    },
    TIMEOUT,
  );

  test.each(["after-create", "after-input", "after-driver-start", "ingest-after-commit", "after-finished-ingested"] as const satisfies readonly CrashPoint[])(
    "a run killed at %s in one of many slices still converges to the clean run's events",
    async (point) => {
      const crash = throwOnNthHit(point, 1);
      const s = await scenario({ slice: noTime, crash: crash.hook });
      expect((await untilReturns(s.deps, s.claimed.turn)).result.outcome).toBe("done");
      expect(crash.fired()).toBe(true);
      expect(await eventsWithoutMessageParts(s.claimed)).toEqual((await clean()).shape);
      expect(spawns(s)).toBe(1);
      expect(await liveSandboxes(s)).toHaveLength(1);
    },
    TIMEOUT,
  );

  test(
    "setup that outlives its slices runs once",
    async () => {
      const s = await scenario({ slice: noTime }, { claim: { repo: repoOf("setup") } });
      expect((await runTurn(s.deps, s.claimed.turn, run("trn-setup"))).outcome).toBe("done");
      expect(linesOf(`${api.root}/workspace/setup-ran-${await keyOf(s)}`)).toHaveLength(1);
      expect((await attemptFacts(s, "workspace.set_up")).map((e) => e.payload)).toEqual([{ ok: true }]);
    },
    TIMEOUT,
  );

  test(
    "a turn that fails with no PR to open stops the sandbox once it is over, and a stop that fails changes nothing",
    async () => {
      const refuse = { mode: "clone" as const, access: async () => ({ kind: "granted" as const }), mint: async () => Promise.reject(Object.assign(new Error("no such repo"), { statusCode: 400 })) } satisfies TurnDeps["source"];
      const { stops, sandboxApi } = stoppable();
      const s = await scenario({ source: refuse }, { sandboxApi });
      expect((await runTurn(s.deps, s.claimed.turn, run("trn-stop", true))).outcome).toBe("failed_start");
      expect(stops).toHaveLength(1);

      const failing = Object.assign(Object.create(api) as LocalSandboxApi, { stop: async () => Promise.reject(Object.assign(new Error("Bad Request"), { statusCode: 400 })) }) as unknown as SandboxApi;
      const other = await scenario({ source: refuse }, { sandboxApi: failing });
      expect((await runTurn(other.deps, other.claimed.turn, run("trn-stop-fails", true))).outcome).toBe("failed_start");
      expect(other.deps.tasks.starts.map((start) => start.task)).toEqual(["advanceJob"]);
    },
    TIMEOUT,
  );

  test(
    "a recipe's start commands run once before each turn's agent, and what they started stays up while the agent works",
    async () => {
      const s = await scenario({ slice: noTime }, { claim: { repo: repoOf("starts") } });
      const key = await keyOf(s);
      const started = `${api.root}/workspace/started-${key}`;
      const crash = throwOnNthHit("after-input", 1);
      await expect(runTurn({ ...s.deps, crash: crash.hook }, s.claimed.turn, run("trn-start"))).rejects.toBeInstanceOf(Crash);
      expect(linesOf(started)).toEqual(["started"]);
      expect((await runTurn({ ...s.deps, crash: noCrash }, s.claimed.turn, run("trn-start"))).outcome).toBe("done");
      expect(linesOf(started), "a retry of the turn does not start them again").toEqual(["started"]);
      expect(inputOf(s.claimed.turn).prompt).not.toContain("start` commands");

      await settleScratchPr(s.claimed);
      const p = await loadTurnProgress(pg.db, s.claimed.turn);
      const followUp = { kind: "steer", cause: { kind: "follow_up", after: s.claimed.turn }, prompt: "and again", model: null, resume: "previous" } as const;
      const next = await pg.db.transaction((tx) => requestTurn(tx, { job: p.job, attempt: { n: p.attempt, version: p.attemptVersion } }, followUp, NO_LIMIT));
      if (next.kind !== "requested") throw new Error(`expected requested, got ${next.kind}`);
      expect((await runTurn({ ...s.deps, crash: noCrash }, next.turn, run("trn-start-2"))).outcome).toBe("done");
      expect(linesOf(started), "the next turn starts them again").toEqual(["started", "started"]);
    },
    TIMEOUT,
  );

  test(
    "a start command that fails does not fail the turn: the agent and the timeline read why",
    async () => {
      const s = await scenario({}, { claim: { repo: repoOf("failsToStart") } });
      expect((await runTurn(s.deps, s.claimed.turn, run("trn-start-fails"))).outcome).toBe("done");
      expect(inputOf(s.claimed.turn).prompt).toContain("port 3000 is taken");
      expect((await readStream(pg.db, attemptStream(s.claimed.job, s.claimed.attempt))).filter((e) => e.type === "turn.ended")).toHaveLength(1);
    },
    TIMEOUT,
  );
});
