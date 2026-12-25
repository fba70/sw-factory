import { gatewayKeyOf, ProvisionHash, type SliceEnd, type TaskName, TurnId } from "@factory/core";
import { createDatabase, directAddress, loadSettings, revivePr, reviveTurn, sealingKeysFrom, unsealRepoSecrets } from "@factory/db";
import { loadDriverBundle } from "@factory/driver/host";
import { configuredAgentImage, localSandboxRoot, type SandboxApi, SandboxClient } from "@factory/sandbox";
import { linearEndpoint } from "@factory/sources/link";
import { LocalSandboxApi } from "@factory/testing/local-sandbox";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { RunChecksInput, runChecks } from "../checks/run-checks";
import { noCommandCrash } from "../command/crash";
import { RunCommandInput, runCommand } from "../command/run-command";
import { AdvanceInput, advanceJob } from "../job/advance-job";
import { noJobCrash } from "../job/crash";
import { AnswerInput, ControlOpsInput, JobStateInput, jobState, smokeAnswer, smokeControl } from "../ops/question";
import { SmokeInput, smokeTurn } from "../ops/smoke";
import { SmokeCommandInput, smokeCommand } from "../ops/smoke-command";
import { SmokeTakeoverInput, smokeTakeover } from "../ops/smoke-takeover";
import { retention, RetentionInput } from "../ops/retention";
import { OpenPrInput, openPr } from "../pr/open-pr";
import { ReconcileInput, reconcile } from "../reconcile/reconcile";
import { SyncRepoInput, syncRepo } from "../repo/sync-repo";
import { attemptOf, inOneSlice, RunOps, sliceFrom, type SliceTask, type TaskSlice, withAttempts } from "../run-task";
import { commandDepsOf, connectionStore, jobDepsOf, type JobWiring, readerOf, sharedRetry, withRetentionDeps } from "../services";
import { ConnectLinearInput, connectLinear } from "../sources/connect-linear";
import { noCrash, parseSelfKill, selfKillAt } from "../turn/crash";
import { TURN_TIMINGS, type TurnDeps } from "../turn/deps";
import { runTurn } from "../turn/run-turn";
import { BuildWarmSnapshotInput, buildWarmSnapshot } from "../warm/build-warm-snapshot";

const DEV_ONLY_KEY = "local-dev-key-local-dev-key-local";
const NO_IMAGE = ProvisionHash.parse("0".repeat(64));

/** The recorded agent, by path: the server that bundles this module gives it no path of its own. */
function recordedAgent(env: TaskSlice["env"], repoRoot: string): string {
  const fixture = env.FACTORY_LOCAL_FIXTURE || `${repoRoot}/packages/testing/fixtures/acp/claude-0.110.1-turn.acp.jsonl`;
  const delayMs = Number(env.FACTORY_LOCAL_AGENT_DELAY_MS || 400);
  return `FAKE_ACP_DELAY_MS=${delayMs} exec '${process.execPath}' --import '${repoRoot}/node_modules/tsx/dist/loader.mjs' '${repoRoot}/packages/testing/src/fake-acp.ts' '${fixture}'`;
}

/** Every slice makes its own client, so the sandboxes live on disk where the next slice finds them. */
async function withLocalDeps<T>({ env, tasks, slice, driverDist }: TaskSlice, run: (deps: TurnDeps, wiring: JobWiring) => Promise<T>): Promise<T> {
  const repoRoot = resolve(driverDist, "../../..");
  const keys = sealingKeysFrom({ FACTORY_ENCRYPTION_KEY: env.FACTORY_ENCRYPTION_KEY ?? DEV_ONLY_KEY });
  const database = createDatabase(directAddress(env), 3);
  const api = new LocalSandboxApi({}, { root: localSandboxRoot(env) });
  mkdirSync(`${api.root}/workspace`, { recursive: true });
  try {
    const sandboxes = new SandboxClient(api as unknown as SandboxApi, { pollMs: 50 });
    const driver = { bundle: loadDriverBundle(driverDist), root: `${api.root}/factory`, credsRoot: `${api.root}/factory/creds` };
    const deps: TurnDeps = {
      db: database.db,
      sandboxes,
      provisionHash: configuredAgentImage(env)?.hash ?? NO_IMAGE,
      tasks,
      maxRunning: (await loadSettings(database.db)).maxRunning,
      networkPolicy: { type: "allow-all" },
      sandboxEnv: {
        FACTORY_AGENT_COMMAND: JSON.stringify(["bash", "-c", recordedAgent(env, repoRoot)]),
        FACTORY_AGENT_USER: "",
        FACTORY_WORKSPACE_ROOT: `${api.root}/workspace`,
        FACTORY_CREDS_ROOT: `${api.root}/factory/creds`,
      },
      gateway: { key: gatewayKeyOf(env) ?? "local" },
      connections: connectionStore(database.db, keys),
      repoSecrets: (repo) => unsealRepoSecrets(database.db, keys, repo),
      driver,
      workspace: { rootInSandbox: `${api.root}/workspace`, user: null },
      source: { mode: "scratch" },
      crash: noCrash,
      slice,
      clock: () => new Date(),
      timings: TURN_TIMINGS,
      log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "turn", msg, ...fields })),
    };
    return await run(deps, { db: database.db, tasks, sandboxes, driver, slice, turnDeps: async () => deps, prReader: async () => null });
  } finally {
    api.dispose();
    await database.end();
  }
}

/** Ends a run as a kill would, without killing the server it runs in: the run never goes on past the point, and its slice fails. */
async function dyingAt<T>(crashAt: string | undefined, run: (crash: TurnDeps["crash"]) => Promise<T>): Promise<T> {
  if (!crashAt) return run(noCrash);
  const killed = Promise.withResolvers<never>();
  const die = () => {
    killed.reject(new Error(`crashAt ${crashAt}: the run was killed`));
    return new Promise<never>(() => {});
  };
  return Promise.race([run(selfKillAt(parseSelfKill(crashAt), die)), killed.promise]);
}

const onDeps = (run: (deps: TurnDeps, input: unknown) => Promise<unknown>): SliceTask => inOneSlice((at, input) => withLocalDeps(at, (deps) => run(deps, input)));

const LOCAL_TASKS = {
  runTurn: async (at, turnId, ops) => {
    const end = await withLocalDeps(at, (deps) => dyingAt(RunOps.parse(ops)?.crashAt, (crash) => runTurn({ ...deps, crash }, TurnId.parse(turnId), attemptOf("runTurn", at.run))));
    return withAttempts(end, at.run);
  },
  reviveTurn: onDeps((deps, turnId) => reviveTurn(deps.db, deps.tasks, TurnId.parse(turnId))),
  revivePr: onDeps((deps, turnId) => revivePr(deps.db, deps.tasks, TurnId.parse(turnId))),
  /** The workspace is a scratch repo with no GitHub remote, so openPr settles every request as failed: scratch_workspace. */
  openPr: inOneSlice((at, input) =>
    withLocalDeps(at, (deps, wiring) =>
      openPr(
        { ...wiring, driver: deps.driver, pullRequests: async () => null, crash: () => {}, log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "pr", msg, ...fields })) },
        OpenPrInput.parse(input),
        attemptOf("openPr", at.run),
      ),
    ),
  ),
  advanceJob: (at, input) => withLocalDeps(at, async (_deps, wiring) => advanceJob(await jobDepsOf(wiring, at.run.runId, noJobCrash, at.env), AdvanceInput.parse(input))),
  runCommand: inOneSlice((at, input) => withLocalDeps(at, (_deps, wiring) => runCommand(commandDepsOf(wiring, noCommandCrash), RunCommandInput.parse(input)))),
  /** The scratch workspace has no remote, so the checks fetch the commit from the job's own checkout on this machine. */
  runChecks: (at, input) => withLocalDeps(at, (deps) => runChecks({ ...deps, crash: () => {} }, RunChecksInput.parse(input), attemptOf("runChecks", at.run))),
  /** Reads GitHub through FACTORY_LOCAL_GITHUB_API_URL, where the verify harness serves its fake GitHub. */
  syncRepo: inOneSlice((at, input) =>
    withLocalDeps(at, (deps) => syncRepo({ db: deps.db, prReader: () => readerOf(deps.db, at.env, sharedRetry()), clock: deps.clock, tasks: deps.tasks, provisionHash: deps.provisionHash }, SyncRepoInput.parse(input))),
  ),
  connectLinear: inOneSlice((at, input) =>
    withLocalDeps(at, (deps) =>
      connectLinear({ db: deps.db, keys: sealingKeysFrom(at.env), publicUrl: at.env.BETTER_AUTH_URL ?? "http://localhost:3001", endpoint: linearEndpoint(at.env) }, ConnectLinearInput.parse(input), attemptOf("connectLinear", at.run)),
    ),
  ),
  /** The workspace is scratch, so the build refuses before it writes a row. */
  buildWarmSnapshot: (at, input) => withLocalDeps(at, (deps) => buildWarmSnapshot({ ...deps, owner: at.run.runId }, BuildWarmSnapshotInput.parse(input))),
  reconcile: onDeps((deps, input) =>
    reconcile({ db: deps.db, tasks: deps.tasks, sandboxes: deps.sandboxes, provisionHash: deps.provisionHash, clock: deps.clock, log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "reconcile", msg, ...fields })) }, ReconcileInput.parse(input)),
  ),
  retention: inOneSlice((at, input) => withRetentionDeps(at, (deps) => retention(deps, RetentionInput.parse(input)))),
  smokeTurn: onDeps((deps, input) => smokeTurn(deps.db, deps.tasks, SmokeInput.parse(input), deps.maxRunning)),
  jobState: onDeps((deps, input) => jobState(deps.db, JobStateInput.parse(input), deps.maxRunning)),
  smokeAnswer: onDeps((deps, input) => smokeAnswer(deps.db, deps.tasks, AnswerInput.parse(input))),
  smokeControl: onDeps((deps, input) => smokeControl(deps.db, deps.tasks, ControlOpsInput.parse(input))),
  smokeTakeover: onDeps((deps, input) => smokeTakeover(deps.db, deps.tasks, SmokeTakeoverInput.parse(input))),
  smokeCommand: onDeps((deps, input) => smokeCommand(deps.db, deps.tasks, SmokeCommandInput.parse(input))),
} satisfies Partial<Record<TaskName, SliceTask>> & Record<string, SliceTask>;

/** One slice of a task against sandboxes on this machine and a recorded agent, for `FACTORY_LOCAL_DEV=true`. */
export const runLocalTaskSlice = (at: TaskSlice): Promise<SliceEnd<unknown>> => sliceFrom(LOCAL_TASKS, "the local factory", at);
