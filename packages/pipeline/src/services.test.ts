import { oneSlice } from "@factory/core";
import { createDatabase, storedGitHubApp } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { fingerprintOf } from "@factory/driver/host";
import { describeDb, freshDatabase, type TestDatabase } from "@factory/testing";
import { afterEach, beforeEach, expect, test } from "@factory/testing/test";
import { setTimeout as sleep } from "node:timers/promises";
import { noCrash } from "./turn/crash";
import { fakeTasks } from "./turn/run-turn-harness";
import { jobEgress, prSecrets, sharedRetry, type TaskContext, withPrDeps, withTurnDeps } from "./services";

describeDb("a task on a database its code has not migrated yet", () => {
  let database: TestDatabase;
  let context: TaskContext;

  beforeEach(async () => {
    database = await freshDatabase({});
    context = {
      env: {
        DATABASE_URL: database.url,
        FACTORY_SANDBOX_IMAGE: `factory-agent@sha256:${"a".repeat(64)}`,
        VERCEL_TOKEN: "token-test",
        VERCEL_TEAM_ID: "team_test",
        VERCEL_PROJECT_ID: "prj_test",
        BETTER_AUTH_URL: "https://factory.test",
        FACTORY_ENCRYPTION_KEY: "k".repeat(32),
      },
      tasks: fakeTasks(),
      slice: oneSlice,
      driverDist: "/nowhere",
    };
  });
  afterEach(async () => {
    await database?.drop();
  });

  const migrationsTable = async () => {
    const probe = createDatabase(database.url, 1);
    try {
      return (await probe.pool.query<{ table: string | null }>("select to_regclass('drizzle.__drizzle_migrations')::text as table")).rows[0]?.table ?? null;
    } finally {
      await probe.end();
    }
  };

  test("runTurn waits for the build's migration instead of migrating itself", async () => {
    const task = withTurnDeps(context, { crash: noCrash }, (deps) => storedGitHubApp(deps.db));
    await sleep(2_500);
    expect(await migrationsTable(), "the task has not migrated").toBeNull();
    await migrate(database.url);
    expect(await task).toBeNull();
  }, 30_000);

  test("openPr runs at once on a database that is already migrated", async () => {
    await migrate(database.url);
    const started = performance.now();
    expect(await withPrDeps(context, (deps) => storedGitHubApp(deps.db))).toBeNull();
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

test("a job sandbox reaches the package registry and GitHub; its harness adds the model's hosts", () => {
  expect(jobEgress()).toEqual({ type: "allow-list", hosts: ["registry.npmjs.org", "github.com", "codeload.github.com"] });
});

test("prSecrets names each value of the job's provider credential once, and a spent value by its fingerprint", () => {
  const [access, refresh, spent] = ["at-0000000000000000000000", "rt-0000000000000000000000", "at-1111111111111111111111"];
  const secrets = prSecrets({ provider: "codex", values: [access!, refresh!, access!, fingerprintOf(access!), fingerprintOf(spent!), fingerprintOf(spent!)] });
  expect(secrets).toEqual([
    { name: "the Codex credential", value: access },
    { name: "the Codex credential", value: refresh },
    { name: "the Codex credential", fingerprint: fingerprintOf(spent!) },
  ]);
  expect(prSecrets({ provider: "claude", values: [] }), "a turn on the gateway was handed nothing").toEqual([]);
});

test("sharedRetry spends one budget over every call that shares it", async () => {
  const slept: number[] = [];
  const base = { attempts: 5, maxWaitMs: 60_000, sleep: async (ms: number) => void slept.push(ms) };
  const retry = sharedRetry(100_000, base as unknown as Parameters<typeof sharedRetry>[1]);
  expect(retry.maxWaitMs).toBe(60_000);
  await retry.sleep(60_000);
  expect(retry.maxWaitMs, "what is left of the budget").toBe(40_000);
  await retry.sleep(40_000);
  expect(retry.maxWaitMs, "nothing is left, so a rate limit ends the call").toBe(0);
  expect(slept).toEqual([60_000, 40_000]);
});
