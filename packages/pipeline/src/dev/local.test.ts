import { isTaskName, oneSlice, type RunStatus, type SliceEnd, type TaskName, type TaskStarter } from "@factory/core";
import { createDatabase, schema, seedRepo } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { describeDb, freshDatabase, RUN_TS, runSync, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll, expect, test } from "@factory/testing/test";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { noTime } from "../slice-harness";
import { runLocalTaskSlice } from "./local";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const TIMEOUT = 120_000;

describeDb("the local factory", () => {
  let database: TestDatabase;
  let env: Record<string, string>;
  let driverDist: string;
  let sandboxRoot: string;

  beforeAll(async () => {
    /** Three levels under the repo root, as `packages/driver/dist` is. */
    driverDist = `${REPO_ROOT}node_modules/.cache/local-test-dist-${process.pid}`;
    mkdirSync(driverDist, { recursive: true });
    const build = runSync([...RUN_TS, `${REPO_ROOT}packages/driver/scripts/build.ts`, driverDist]);
    if (build.exitCode !== 0) throw new Error(build.stderr.toString());
    database = await freshDatabase({ setup: migrate });
    const pg = createDatabase(database.url, 1);
    await seedRepo(pg.db, "acme/local" as never);
    await pg.db.insert(schema.users).values({ id: "owner1", name: "Octo Cat", email: "octocat@example.test" });
    await pg.db.insert(schema.accounts).values({ id: "acc1", userId: "owner1", providerId: "github", accountId: "583231" });
    await pg.db.insert(schema.ownerBinding).values({ userId: "owner1", email: "octocat@example.test" });
    await pg.end();
    sandboxRoot = mkdtempSync(join(tmpdir(), "local-factory-"));
    env = { DATABASE_URL: database.url, FACTORY_LOCAL_SANDBOX_ROOT: sandboxRoot, FACTORY_LOCAL_AGENT_DELAY_MS: "5" };
  });
  afterAll(async () => {
    rmSync(driverDist, { recursive: true, force: true });
    rmSync(sandboxRoot, { recursive: true, force: true });
    await database?.drop();
  });

  /** Runs each started task to its end, one slice after another and a failed attempt again, as the workflow does. */
  function runner(slice = oneSlice) {
    const runs = new Map<string, { task: string; attempts: number; slices: number; status: RunStatus; settled: Promise<unknown> }>();
    const at = (task: string, args: unknown[], runId: string, attempt = 1) => ({ task, args, run: { runId, attempt }, slice, tasks, driverDist, env });
    async function drive(task: TaskName, args: unknown[], runId: string) {
      const run = runs.get(runId)!;
      for (let attempt = 1; attempt <= 3; attempt++) {
        run.attempts = attempt;
        try {
          for (let end: SliceEnd<unknown> | null = null; end?.kind !== "done"; run.slices++) {
            if (end) await new Promise((resolve) => setTimeout(resolve, 10));
            end = await runLocalTaskSlice(at(task, args, runId, attempt));
          }
          run.status = "succeeded";
          return;
        } catch {
          run.status = "failed";
        }
      }
    }
    const tasks: TaskStarter = {
      async start(task, args, key) {
        const runId = `run:${key}`;
        if (!runs.has(runId)) {
          const run = { task, attempts: 0, slices: 0, status: "running" as RunStatus, settled: Promise.resolve() as Promise<unknown> };
          runs.set(runId, run);
          run.settled = drive(task, args, runId);
        }
        return { runId };
      },
      status: async (runId) => runs.get(runId)?.status ?? "failed",
      cancel: async () => "over",
    };
    const ask = async (task: string, args: unknown[]) => {
      const end = await runLocalTaskSlice(at(task, args, `ops:${randomUUID()}`));
      if (end.kind !== "done") throw new Error(`${task} did not end`);
      return end.value as Record<string, unknown>;
    };
    const settled = async () => {
      for (let seen = -1; seen !== runs.size; ) {
        seen = runs.size;
        await Promise.all([...runs.values()].map((run) => run.settled));
      }
    };
    return { runs, ask, settled };
  }

  type Shown = { turns: { outcome: string | null; generation: number | null }[] };

  test.each([
    ["in one go", oneSlice, undefined, 1],
    ["in the shortest slices", noTime, undefined, 1],
    ["after a crash point ended its first attempt", oneSlice, "after-attach", 2],
  ] as const)(
    "a job's turn runs the recorded agent to its end %s, with a new client for each slice",
    async (_how, slice, crashAt, attempts) => {
      const local = runner(slice);
      const started = await local.ask("smokeTurn", [{ prompt: "Say hello", repo: "acme/local", ...(crashAt ? { crashAt } : {}) }]);
      await local.settled();
      const state = (await local.ask("jobState", [{ job: started.job }])) as unknown as Shown;
      expect(state.turns.map((turn) => turn.outcome)).toEqual(["done"]);
      const turn = [...local.runs.values()].find((run) => run.task === "runTurn");
      expect(turn).toMatchObject({ status: "succeeded", attempts });
      if (slice === noTime) expect(turn?.slices).toBeGreaterThan(5);
    },
    TIMEOUT,
  );

  test("a task that needs a deployment is refused by name", async () => {
    expect(isTaskName("connectLogin")).toBe(true);
    await expect(runLocalTaskSlice({ task: "connectLogin", args: [{}], run: { runId: "r", attempt: 1 }, slice: oneSlice, tasks: {} as TaskStarter, driverDist, env })).rejects.toThrow('the local factory has no task "connectLogin"');
  });
});
