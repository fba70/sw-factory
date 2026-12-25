import { actorOf, GATEWAY_HOST, type Recipe, RepoFullName } from "@factory/core";
import { attemptStream, saveRepoSecret, seedRepo, loadTurnProgress, readStream, recipeHashOf, recordRecipeRead, schema } from "@factory/db";
import { describeDb, FAKE_ACP_AGENT, RUN_TS_SHELL } from "@factory/testing";
import { beforeAll, describe, expect, test } from "@factory/testing/test";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { noCrash } from "./crash";
import type { TurnDeps } from "./deps";
import { jobPolicy } from "./connection";
import type { TurnResult } from "./run-turn";
import { api, eventsWithoutMessageParts, FAST_TIMINGS, FIXTURE, LLM_KEY, pg, run, runTurn, type Scenario, scenario, SETUP_KILLS, setUpRunTurn, spawns, throwOnNthHit, TIMEOUT, untilReturns } from "./run-turn-harness";

describeDb("runTurn in a repo with a recipe", () => {
  setUpRunTurn();

  describe("a repo with a recipe", () => {
    const GATEWAY = { [GATEWAY_HOST]: { authorization: "Bearer vck_test" } };
    const SECRETS = { token: `tok-${randomUUID()}`, unlisted: `unl-${randomUUID()}`, echoed: `ech-${randomUUID()}`, leaked: `lkd-${randomUUID()}` };
    const RECIPES = {
      ok: { setup: ["sleep 0.3", "pwd >> setup-ran"], checks: {} },
      fails: {
        setup: ["pwd >> setup-ran", "echo NPM_TOKEN=supersecretvalue; echo 'npm ERR! boom' >&2; exit 1", "echo never ran >> setup-ran"],
        checks: {},
        env: [{ name: "NPM_TOKEN", purpose: "the private registry", required: false }],
      },
      slow: { setup: ["sleep 30"], checks: {} },
      hosts: { setup: ["true"], checks: {}, hosts: ["npm.pkg.github.com"], runtimes: { bun: "1.4.4" } },
      secret: {
        setup: [`test "$API_TOKEN" = '${SECRETS.token}'`, 'test -z "${UNLISTED:-}"', "pwd >> setup-ran"],
        checks: {},
        env: [{ name: "API_TOKEN", purpose: "the test API", required: true }],
      },
      missing: { setup: ["pwd >> setup-ran"], checks: {}, env: [{ name: "NEEDED_TOKEN", purpose: "", required: true }, { name: "API_TOKEN", purpose: "", required: false }] },
      echoes: { setup: ['echo "the token is $API_TOKEN"; exit 1'], checks: {}, env: [{ name: "API_TOKEN", purpose: "", required: true }] },
      leaks: { setup: ['echo "$LEAKED" > .env.local', "pwd >> setup-ran"], checks: {} },
    } satisfies Record<string, Recipe>;
    const repoOf = (name: keyof typeof RECIPES) => RepoFullName.parse(`acme/setup-${name}`);
    let pinnedRun: Promise<{ s: Scenario; result: TurnResult; shape: string[] }> | undefined;

    beforeAll(async () => {
      for (const [name, recipe] of Object.entries(RECIPES)) {
        const repo = repoOf(name as keyof typeof RECIPES);
        await seedRepo(pg.db, repo);
        await recordRecipeRead(pg.db, repo, "f".repeat(40), { kind: "ok", recipe }, new Date(), null);
      }
      const owner = actorOf("owner1");
      await saveRepoSecret(pg.db, LLM_KEY, { repo: repoOf("secret"), name: "API_TOKEN", value: SECRETS.token, by: owner, requestId: randomUUID() });
      await saveRepoSecret(pg.db, LLM_KEY, { repo: repoOf("secret"), name: "UNLISTED", value: SECRETS.unlisted, by: owner, requestId: randomUUID() });
      await saveRepoSecret(pg.db, LLM_KEY, { repo: repoOf("missing"), name: "API_TOKEN", value: SECRETS.token, by: owner, requestId: randomUUID() });
      await saveRepoSecret(pg.db, LLM_KEY, { repo: repoOf("echoes"), name: "API_TOKEN", value: SECRETS.echoed, by: owner, requestId: randomUUID() });
      await saveRepoSecret(pg.db, LLM_KEY, { repo: repoOf("leaks"), name: "LEAKED", value: SECRETS.leaked, by: owner, requestId: randomUUID() });
    });

    const setupDirOf = async (s: Scenario) => {
      const key = (await loadTurnProgress(pg.db, s.claimed.turn)).job.key;
      return { dir: `${api.root}/factory/setup`, key };
    };
    const eventsHolding = async (value: string) => (await pg.db.execute(sql`select type from events where payload::text like ${`%${value}%`}`)).rows;

    const inRepo = (name: keyof typeof RECIPES, over: Partial<TurnDeps> = {}) => scenario(over, { claim: { repo: repoOf(name) } });
    const workspaceOf = async (s: Scenario) => `${api.root}/workspace/${(await loadTurnProgress(pg.db, s.claimed.turn)).job.key}`;
    const setupRuns = async (s: Scenario) => {
      const marker = `${await workspaceOf(s)}/setup-ran`;
      return existsSync(marker) ? readFileSync(marker, "utf8").trim().split("\n") : [];
    };
    const attemptFacts = async (s: Scenario) => readStream(pg.db, attemptStream(s.claimed.job, s.claimed.attempt));
    const pinned = () =>
      (pinnedRun ??= inRepo("ok").then(async (s) => {
        const result = await runTurn(s.deps, s.claimed.turn, run("trn-pinned"));
        return { s, result, shape: await eventsWithoutMessageParts(s.claimed) };
      }));

    test(
      "the attempt pins the recipe, runs its setup once in the workspace before the turn starts, and widens no allow-all policy",
      async () => {
        const { s, result, shape } = await pinned();
        expect(result.outcome).toBe("done");
        expect(shape.filter((line) => line.startsWith("attempt"))).toEqual([
          "attempt 1 attempt.started",
          "attempt 2 turn.requested",
          "attempt 3 sandbox.reserved",
          "attempt 4 sandbox.attached",
          "attempt 5 workspace.prepared",
          "attempt 6 workspace.set_up",
          "attempt 7 turn.started",
          "attempt 8 turn.ended",
          "attempt 9 pr.dispatched",
        ]);
        const facts = await attemptFacts(s);
        expect(facts.find((e) => e.type === "sandbox.reserved")?.payload).toMatchObject({ recipe_hash: recipeHashOf(RECIPES.ok) });
        expect(facts.find((e) => e.type === "workspace.set_up")?.payload).toEqual({ ok: true });
        expect((await setupRuns(s)).map((dir) => realpathSync(dir)), "setup ran once, in the job's checkout").toEqual([realpathSync(await workspaceOf(s))]);
        expect(spawns(s)).toBe(1);
      },
      TIMEOUT,
    );

    test("the job policy adds the pinned recipe's hosts to an allow-list, and nothing without a pin", async () => {
      const s = await inRepo("hosts", { networkPolicy: { type: "allow-list", hosts: ["github.com"] } });
      const p = await loadTurnProgress(pg.db, s.claimed.turn);
      const withPin = await jobPolicy(s.deps, { ...p, setup: { state: "pending", recipe: recipeHashOf(RECIPES.hosts) } });
      expect(withPin).toEqual({ kind: "ready", policy: { type: "allow-list", headers: GATEWAY, hosts: ["github.com", GATEWAY_HOST, "bun.sh", "npm.pkg.github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"] }, credential: "gateway" });
      expect(await jobPolicy(s.deps, { ...p, setup: { state: "none" } })).toEqual({ kind: "ready", policy: { type: "allow-list", headers: GATEWAY, hosts: ["github.com", GATEWAY_HOST] }, credential: "gateway" });
    });

    test.each(SETUP_KILLS)(
      "a run that dies at %s, hit %d, converges to the clean run's events and runs setup once",
      async (point, k) => {
        const reference = await pinned();
        const crash = throwOnNthHit(point, k);
        const s = await inRepo("ok", { crash: crash.hook });
        const { result } = await untilReturns(s.deps, s.claimed.turn);
        if (k === 1) expect(crash.fired(), `${point} was reached`).toBe(true);
        expect(result.outcome).toBe("done");
        expect(await eventsWithoutMessageParts(s.claimed)).toEqual(reference.shape);
        expect(await setupRuns(s), "setup ran once").toHaveLength(1);
        expect(spawns(s), "one agent spawned").toBe(1);
      },
      TIMEOUT,
    );

    test(
      "a zombie and its retry launching setup at once run it once",
      async () => {
        const s = await inRepo("ok");
        const [a, b] = await Promise.all([runTurn(s.deps, s.claimed.turn, run("trn-zombie")), runTurn(s.deps, s.claimed.turn, run("trn-retry"))]);
        expect([a.outcome, b.outcome]).toEqual(["done", "done"]);
        expect(await eventsWithoutMessageParts(s.claimed)).toEqual((await pinned()).shape);
        expect(await setupRuns(s)).toHaveLength(1);
      },
      TIMEOUT,
    );

    test.each([0, 1])(
      "a setup command that exits 1 ends the turn failed_setup and fails the job, with the step and a scrubbed excerpt, starting no agent (crash after setup: %d)",
      async (crashes) => {
        const crash = throwOnNthHit("after-setup", 1);
        const s = await inRepo("fails", { crash: crashes ? crash.hook : noCrash });
        const { result, runs } = await untilReturns(s.deps, s.claimed.turn);
        expect(runs).toBe(1 + crashes);
        expect(result.outcome).toBe("failed_setup");
        const facts = await attemptFacts(s);
        expect(facts.map((e) => e.type)).toEqual(["attempt.started", "turn.requested", "sandbox.reserved", "sandbox.attached", "workspace.prepared", "workspace.set_up", "turn.ended"]);
        const setUp = facts.find((e) => e.type === "workspace.set_up")?.payload as { ok: false; exit_code: number; step: string; excerpt: string };
        expect(setUp).toMatchObject({ ok: false, exit_code: 20, step: "a setup command failed" });
        expect(setUp.excerpt).toContain("npm ERR! boom");
        expect(setUp.excerpt).toContain("== setup 2 exited 1");
        expect(setUp.excerpt).not.toContain("supersecretvalue");
        expect(facts.find((e) => e.type === "turn.ended")?.payload).toMatchObject({ outcome: "failed_setup" });
        expect((await pg.db.select().from(schema.jobs).where(eq(schema.jobs.id, s.claimed.job)))[0]).toMatchObject({ stage: "failed" });
        expect(await setupRuns(s), "setup stopped at the failing command and ran once").toHaveLength(1);
        expect(spawns(s), "no agent started").toBe(0);
        expect(s.deps.tasks.starts.map((start) => start.task), "no PR, and no retry").toEqual(["advanceJob"]);
      },
      TIMEOUT,
    );

    test(
      "a setup that runs past its limit is stopped in the sandbox and ends the turn failed_setup",
      async () => {
        const s = await inRepo("slow", { timings: { ...FAST_TIMINGS, setupMs: 1_000 } });
        const started = Date.now();
        expect((await runTurn(s.deps, s.claimed.turn, run("trn-slow"))).outcome).toBe("failed_setup");
        expect(Date.now() - started, "the limit, not the 30 s command, ended it").toBeLessThan(20_000);
        expect((await attemptFacts(s)).find((e) => e.type === "workspace.set_up")?.payload).toMatchObject({ ok: false, exit_code: 124, step: "setup ran past its time limit" });
      },
      TIMEOUT,
    );

    describe("with secrets", () => {
      test(
        "setup commands get the recipe's secrets and no other; the env file is gone and the agent's environment holds none",
        async () => {
          const s = await inRepo("secret");
          const agentEnv = `${s.marker}.env`;
          s.deps.sandboxEnv = { ...s.deps.sandboxEnv, FACTORY_AGENT_COMMAND: JSON.stringify(["bash", "-c", `env > '${agentEnv}'; echo $$ >> '${s.marker}'; exec ${RUN_TS_SHELL} '${FAKE_ACP_AGENT}' '${FIXTURE}'`]) };
          expect((await runTurn(s.deps, s.claimed.turn, run("trn-secret"))).outcome).toBe("done");
          expect((await attemptFacts(s)).find((e) => e.type === "workspace.set_up")?.payload).toEqual({ ok: true });
          expect(await setupRuns(s), "the token matched and UNLISTED was not set").toHaveLength(1);
          const { dir, key } = await setupDirOf(s);
          expect(existsSync(`${dir}/${key}.env`), "the env file was removed").toBe(false);
          expect(existsSync(`${dir}/${key}.scan`), "the scan file was removed").toBe(false);
          const env = readFileSync(agentEnv, "utf8");
          expect(env).not.toContain(SECRETS.token);
          expect(env).not.toContain(SECRETS.unlisted);
          expect(await eventsHolding(SECRETS.token)).toEqual([]);
        },
        TIMEOUT,
      );

      test.each([
        ["after-setup-launch", 1],
        ["after-setup", 1],
      ] as const)(
        "a run that dies at %s, hit %d, runs setup once with the secrets and leaves no env file",
        async (point, k) => {
          const crash = throwOnNthHit(point, k);
          const s = await inRepo("secret", { crash: crash.hook });
          const { result, runs } = await untilReturns(s.deps, s.claimed.turn);
          expect(runs).toBe(2);
          expect(result.outcome).toBe("done");
          expect(await setupRuns(s)).toHaveLength(1);
          const { dir, key } = await setupDirOf(s);
          expect(readdirSync(dir).filter((file) => file.startsWith(`${key}.`) && !/\.(sh|log|code|lock|given|launched)$/.test(file)), "only the script, log, code, lock, launch times and the given names stay").toEqual([]);
          expect(new Set(readFileSync(`${dir}/${key}.given`, "utf8").trim().split("\n")), "the names setup was given, never a value").toEqual(new Set(["API_TOKEN"]));
        },
        TIMEOUT,
      );

      test(
        "a required secret that is not saved fails setup before anything runs, naming it",
        async () => {
          const s = await inRepo("missing");
          const execsBefore = api.execs.length;
          expect((await runTurn(s.deps, s.claimed.turn, run("trn-missing"))).outcome).toBe("failed_setup");
          const setUp = (await attemptFacts(s)).find((e) => e.type === "workspace.set_up")?.payload;
          expect(setUp).toEqual({ ok: false, exit_code: null, step: "required secrets are not saved: NEEDED_TOKEN", excerpt: "Save NEEDED_TOKEN under Secrets on /repos, then retry the job. Setup did not run." });
          const { key } = await setupDirOf(s);
          expect(api.execs.slice(execsBefore).filter((command) => command.includes("setsid bash") && command.includes(`/setup/${key}`)), "setup was never launched").toEqual([]);
          expect(await setupRuns(s)).toEqual([]);
          expect(spawns(s)).toBe(0);
        },
        TIMEOUT,
      );

      test(
        "a value setup prints is [redacted] in the excerpt and absent from every event",
        async () => {
          const s = await inRepo("echoes");
          expect((await runTurn(s.deps, s.claimed.turn, run("trn-echoes"))).outcome).toBe("failed_setup");
          const setUp = (await attemptFacts(s)).find((e) => e.type === "workspace.set_up")?.payload as { excerpt: string };
          expect(setUp.excerpt).toContain("the token is [redacted]");
          expect(setUp.excerpt).not.toContain(SECRETS.echoed);
          expect(await eventsHolding(SECRETS.echoed)).toEqual([]);
        },
        TIMEOUT,
      );

      test(
        "a setup that writes a secret into the checkout fails, naming the secret and the file but not the value; with no env list it gets every saved secret",
        async () => {
          const s = await inRepo("leaks");
          expect((await runTurn(s.deps, s.claimed.turn, run("trn-leaks"))).outcome).toBe("failed_setup");
          const setUp = (await attemptFacts(s)).find((e) => e.type === "workspace.set_up")?.payload as { exit_code: number | null; step: string; excerpt: string };
          expect(setUp).toMatchObject({ exit_code: null, step: "setup left LEAKED on disk" });
          expect(setUp.excerpt).toEndWith("/.env.local");
          expect(setUp.excerpt).toStartWith("LEAKED: ");
          expect(readFileSync(`${await workspaceOf(s)}/.env.local`, "utf8").trim(), "setup did get the secret").toBe(SECRETS.leaked);
          expect(await eventsHolding(SECRETS.leaked)).toEqual([]);
          expect(spawns(s), "no agent started").toBe(0);
        },
        TIMEOUT,
      );
    });
  });
});
