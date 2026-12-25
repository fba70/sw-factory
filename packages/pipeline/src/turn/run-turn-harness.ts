import { actorOf, oneSlice, ProvisionHash, RepoFullName, type RunStatus, type TaskAttempt, type TaskStarter, type TurnId } from "@factory/core";
import { type Claimed, claimJob, createDatabase, type JobDraft, seedRepo, type Database, loadPrHandoff, loadTurnProgress, readStream, recordPrResult, schema, sealingKeysFrom, unsealRepoSecrets } from "@factory/db";
import { migrate } from "@factory/db/migrate";
import { type DriverBundle, loadDriverBundle } from "@factory/driver/host";
import { type SandboxApi, SandboxClient } from "@factory/sandbox";
import { FAKE_ACP_AGENT, freshDatabase, LocalSandboxApi, NO_LIMIT, RUN_TS, RUN_TS_SHELL, runSync, started, type Started, type TestDatabase } from "@factory/testing";
import { afterAll, beforeAll } from "@factory/testing/test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { asc, eq } from "drizzle-orm";
import { auditTurn } from "../ops/audit";
import { type CrashHook, type CrashPoint, noCrash } from "./crash";
import type { TurnDeps, TurnTimings } from "./deps";
import { runTurn as runTurnSlice, type TurnResult } from "./run-turn";
import { connectionStore } from "../services";
import { driveSlices } from "../slice-harness";

export const OWNER = { actor: actorOf("owner"), role: "owner" } as const;

export const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
export const FIXTURE = `${REPO_ROOT}packages/testing/fixtures/acp/claude-0.110.1-turn.acp.jsonl`;
export const IMAGE_HASH = ProvisionHash.parse("a".repeat(64));
export const TIMEOUT = 60_000;
export const LLM_KEY = sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: "k".repeat(32) });

export const run = (runId: string, last = false): TaskAttempt => ({ runId, last });

export const FAST_TIMINGS: TurnTimings = { segmentMs: 30_000, reattachDelayMs: () => 10, batchLines: 4, batchMs: 20, setupMs: 60_000 };

/** Reached only by an attempt that pinned a recipe. */
export const SETUP_POINTS: readonly CrashPoint[] = ["after-setup-launch", "after-setup"];
export const SETUP_KILLS = [...SETUP_POINTS.flatMap((point) => [1, 2].map((k) => [point, k] as const)), ...(["after-reserve", "after-create", "after-prepare", "after-input"] as const).map((point) => [point, 1] as const)];

export class Crash extends Error {
  override readonly name = "Crash";
}

export function throwOnNthHit(point: CrashPoint, k: number) {
  let hits = 0;
  const hook: CrashHook = (at) => {
    if (at === point && ++hits === k) throw new Crash(`${point} #${k}`);
  };
  return { hook, fired: () => hits >= k };
}

export function fakeTasks(): TaskStarter & { starts: { task: string; key: string }[] } {
  const runs = new Map<string, string>();
  const starts: { task: string; key: string }[] = [];
  return {
    starts,
    async start(task, _args, key) {
      starts.push({ task, key });
      if (!runs.has(key)) runs.set(key, `trn-${runs.size + 1}`);
      return { runId: runs.get(key)! };
    },
    status: async (): Promise<RunStatus> => "running",
    cancel: async () => "canceled" as const,
  };
}

export let database: TestDatabase;
export let pg: Database;
export let api: LocalSandboxApi;
export let bundle: DriverBundle;
let n = 0;
let cleanRun: Promise<{ s: Scenario; created: number; result: TurnResult }> | undefined;

/** Registers the setup every runTurn suite shares: call it first in its describe. The suites are separate files so that they run at the same time. */
export function setUpRunTurn() {
  beforeAll(async () => {
    const dist = `${process.env.TMPDIR ?? "/tmp"}/run-turn-dist-${process.pid}`;
    const build = runSync([...RUN_TS, `${REPO_ROOT}packages/driver/scripts/build.ts`, dist]);
    if (build.exitCode !== 0) throw new Error(build.stderr.toString());
    bundle = loadDriverBundle(dist);
    database = await freshDatabase({ setup: migrate });
    pg = createDatabase(database.url, 8);
    await seedRepo(pg.db, RepoFullName.parse("acme/web"));
    api = new LocalSandboxApi();
    mkdirSync(`${api.root}/workspace`, { recursive: true });
  });
  afterAll(async () => {
    api?.dispose();
    await pg?.end();
    await database?.drop();
  });
}

export interface Scenario {
  claimed: Started<Claimed>;
  deps: TurnDeps & { tasks: ReturnType<typeof fakeTasks> };
  marker: string;
}

export function scenario(over: Partial<TurnDeps> = {}, { agentDelayMs = 0, sandboxApi, claim = {} }: { agentDelayMs?: number; sandboxApi?: SandboxApi; claim?: Partial<JobDraft> } = {}): Promise<Scenario> {
  const marker = `${api.root}/spawned-${n++}`;
  const deps = {
    db: pg.db,
    sandboxes: new SandboxClient(sandboxApi ?? (api as unknown as SandboxApi), { pollMs: 10 }),
    provisionHash: IMAGE_HASH,
    tasks: fakeTasks(),
    maxRunning: NO_LIMIT,
    networkPolicy: { type: "allow-all" },
    sandboxEnv: {
      FACTORY_AGENT_COMMAND: JSON.stringify(["bash", "-c", `echo $$ >> '${marker}'; FAKE_ACP_DELAY_MS=${agentDelayMs} exec ${RUN_TS_SHELL} '${FAKE_ACP_AGENT}' '${FIXTURE}'`]),
      FACTORY_AGENT_USER: "",
      FACTORY_WORKSPACE_ROOT: `${api.root}/workspace`,
      FACTORY_CREDS_ROOT: `${api.root}/factory/creds`,
    },
    gateway: { key: "vck_test" },
    connections: connectionStore(pg.db, LLM_KEY),
    repoSecrets: (repo) => unsealRepoSecrets(pg.db, LLM_KEY, repo),
    driver: { bundle, root: `${api.root}/factory`, credsRoot: `${api.root}/factory/creds` },
    workspace: { rootInSandbox: `${api.root}/workspace`, user: null },
    source: { mode: "scratch" },
    crash: noCrash,
    slice: oneSlice,
    clock: () => new Date(),
    timings: FAST_TIMINGS,
    log: () => {},
    ...over,
  } satisfies TurnDeps;
  return claimJob(pg.db, { source: "dashboard", externalId: randomUUID(), task: "Create hello.txt", repo: RepoFullName.parse("acme/web"), claimedBy: "test", ...claim }, NO_LIMIT).then(started).then((claimed) => ({
    claimed,
    deps: deps as Scenario["deps"],
    marker,
  }));
}

/** Runs a turn slice by slice until it is done. */
export const runTurn = (deps: TurnDeps, turn: TurnId, attempt: TaskAttempt): Promise<TurnResult> => driveSlices(() => runTurnSlice(deps, turn, attempt));

export async function untilReturns(deps: TurnDeps, turn: TurnId): Promise<{ result: TurnResult; runs: number }> {
  for (let n = 1; n <= 20; n++) {
    try {
      return { result: await runTurn(deps, turn, run(`trn-run-${n}`)), runs: n };
    } catch (error) {
      if (!(error instanceof Crash)) throw error;
    }
  }
  throw new Error(`turn ${turn} did not finish in 20 runs`);
}

export async function eventsWithoutMessageParts(c: Started<Claimed>): Promise<string[]> {
  const rows = await pg.db
    .select({ stream: schema.events.stream, version: schema.events.streamVersion, type: schema.events.type })
    .from(schema.events)
    .where(eq(schema.events.job, c.job))
    .orderBy(asc(schema.events.stream), asc(schema.events.streamVersion));
  const kind = (stream: string) => stream.slice(0, stream.indexOf(":"));
  return [
    ...rows.filter((r) => kind(r.stream) !== "turn").map((r) => `${kind(r.stream)} ${r.version} ${r.type}`),
    ...rows.filter((r) => kind(r.stream) === "turn" && r.type !== "agent.message").map((r) => `turn ${r.type}`),
  ];
}

export async function settleScratchPr(c: Pick<Started<Claimed>, "job" | "attempt" | "turn">) {
  const handoff = await loadPrHandoff(pg.db, { job: c.job, attempt: c.attempt, turn: c.turn, requestSeq: null });
  const [dispatched] = (await readStream(pg.db, `attempt:${c.job}#${c.attempt}`)).filter((e) => e.type === "pr.dispatched" && (e.payload as { turn_id: string }).turn_id === c.turn);
  await recordPrResult(pg.db, handoff, { kind: "failed", reason: "scratch_workspace", detail: "the base exists only in the sandbox" }, (dispatched?.payload as { run_id: string }).run_id);
}

export const audit = (s: Scenario) => auditTurn({ db: pg.db, sandboxes: s.deps.sandboxes, driver: s.deps.driver }, s.claimed.turn);
export const spawns = (s: Scenario) => (existsSync(s.marker) ? readFileSync(s.marker, "utf8").trim().split("\n").length : 0);
export const liveSandboxes = async (s: Scenario) => s.deps.sandboxes.listFirstPage({ name: (await loadTurnProgress(pg.db, s.claimed.turn)).sandbox.name });

export const clean = () =>
  (cleanRun ??= scenario().then(async (s) => {
    const before = api.created.length;
    const result = await runTurn(s.deps, s.claimed.turn, run("trn-clean"));
    return { s, created: api.created.length - before, result };
  })).then(async (run) => ({ ...run, shape: await eventsWithoutMessageParts(run.s.claimed) }));

export const attemptFacts = async (s: Scenario, type: string) => (await readStream(pg.db, `attempt:${s.claimed.job}#1`)).filter((e) => e.type === type);
