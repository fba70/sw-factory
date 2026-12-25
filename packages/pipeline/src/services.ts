import { BRIEF_SCHEMA_WAIT_MS, gatewayKeyOf, HARNESSES, JOB_LIMITS, keptSandboxMs, type ProviderId, retentionPolicy, type RepoFullName, schemaWaitMs, type SliceClock, type TaskStarter, type TurnId } from "@factory/core";
import {
  awaitSchema,
  connectionMethod,
  createDatabase,
  directAddress,
  type Db,
  gitHubAppCredentials,
  harnessOfTurn,
  loadSettings,
  type SealingKeys,
  sealingKeysFrom,
  unsealConnection,
  unsealRepoSecrets,
  writeBackLogin,
} from "@factory/db";
import { authSecretValues, driverHost, type DriverHostOptions, type DriverBundle, fingerprintOf, type HandedSecret, loadDriverBundle } from "@factory/driver/host";
import { setTimeout as sleep } from "node:timers/promises";
import { type AppCredentials, cloneAccess, gitHubApp, GitHubError, gitHubFetch, prReader, type PrReader, pullRequests, RATE_LIMIT_RETRY, type RetryPolicy, type Secret } from "@factory/github";
import { linearEndpoint } from "@factory/sources/link";
import { linearConnection, sourceLinks } from "./sources/links";
import { connectPlatform, type NetworkPolicy, type Platform, type SandboxClient } from "@factory/sandbox";
import type { ChecksDeps } from "./checks/run-checks";
import type { CommandCrashHook } from "./command/crash";
import type { CommandDeps } from "./command/run-command";
import type { JobCrashHook } from "./job/crash";
import type { JobDeps } from "./job/deps";
import type { LoginDeps } from "./connect/login";
import type { ConfigureWebhookDeps } from "./ops/configure-webhook";
import type { RetentionDeps } from "./ops/retention";
import type { ConnectSlackDeps } from "./ops/connect-slack";
import type { SlackSyncDeps } from "./slack/slack-sync";
import type { PrDeps } from "./pr/open-pr";
import type { ReconcileDeps } from "./reconcile/reconcile";
import type { SyncRepoDeps } from "./repo/sync-repo";
import type { WarmBuildDeps } from "./warm/build-warm-snapshot";
import type { ConnectLinearDeps } from "./sources/connect-linear";
import type { IngestSourceDeps } from "./sources/ingest-source";
import { type CrashHook, noCrash } from "./turn/crash";
import { runTurn } from "./turn/run-turn";
import { Refused } from "./failure";
import { authOf } from "./turn/connection";
import { type CloneCredential, type ConnectionStore, type RepoAccess, TURN_TIMINGS, type TurnDeps, type WorkspaceSource } from "./turn/deps";

type Env = Record<string, string | undefined>;

/** What a slice is given besides its input. The caller names the driver's directory, since a bundled module has no stable path of its own. */
export interface TaskContext {
  env: Env;
  tasks: TaskStarter;
  slice: SliceClock;
  driverDist: string;
}

/** A turn adds the hosts of its harness, and a repo those of its recipe. */
export const jobEgress = (): NetworkPolicy => ({ type: "allow-list", hosts: ["registry.npmjs.org", "github.com", "codeload.github.com"] });

export type ProviderSecrets = { provider: ProviderId; values: readonly HandedSecret[] };

export const prSecrets = ({ provider, values }: ProviderSecrets): Secret[] => credentialSecrets(`the ${HARNESSES[provider].label} credential`, values);

function credentialSecrets(name: string, values: readonly HandedSecret[]): Secret[] {
  const held = new Set(values.flatMap((value) => (typeof value === "string" ? [value] : [])));
  const heldHashes = new Set([...held].map((value) => fingerprintOf(value).sha256));
  const spent = new Map(values.flatMap((value) => (typeof value === "string" || heldHashes.has(value.sha256) ? [] : [[value.sha256, value] as const])));
  return [...[...held].map((value) => ({ name, value })), ...[...spent.values()].map((fingerprint) => ({ name, fingerprint }))];
}

export async function jobPrSecrets(db: Db, keys: SealingKeys, turn: TurnId, handed: readonly HandedSecret[]): Promise<Secret[]> {
  const harness = await harnessOfTurn(db, turn);
  const opened = await unsealConnection(db, keys, harness);
  return prSecrets({ provider: harness, values: [...handed, ...(opened ? authSecretValues(authOf(opened.secret)) : [])] });
}

export const connectionStore = (db: Db, keys: SealingKeys): ConnectionStore => ({
  method: (provider) => connectionMethod(db, provider),
  open: (provider) => unsealConnection(db, keys, provider),
  writeBack: (provider, authFile, readAt) => writeBackLogin(db, keys, provider, authFile, readAt),
});

const SERVICE = "a task";

const required = (env: Env, ...names: string[]) => {
  const missing = names.filter((name) => !env[name]);
  if (missing.length) throw new Error(`${SERVICE} needs ${missing.join(", ")} in its environment`);
};

function publicUrlOf(env: Env): string {
  required(env, "BETTER_AUTH_URL");
  return env.BETTER_AUTH_URL!;
}

const platformOf = (env: Env, ...alsoNeeds: string[]): Platform => connectPlatform(env, SERVICE, ["DATABASE_URL", ...alsoNeeds]);

const bundles = new Map<string, DriverBundle>();
const driverOf = ({ driverDist }: TaskContext): DriverHostOptions => ({
  get bundle() {
    const bundle = bundles.get(driverDist) ?? loadDriverBundle(driverDist);
    bundles.set(driverDist, bundle);
    return bundle;
  },
});

const log = (msg: string, fields: Record<string, unknown> = {}) => console.error(JSON.stringify({ level: "info", component: "turn", msg, ...fields }));

/** The build migrates, and a run may span two deployments, so a task waits for the schema its code expects. */
async function withDatabase<T>(env: Env, poolSize: number, waitMs: number, run: (db: Db) => Promise<T>): Promise<T> {
  const database = createDatabase(directAddress(env), poolSize);
  try {
    await awaitSchema(database.pool, { waitMs });
    return await run(database.db);
  } finally {
    await database.end();
  }
}

export function cloneSource(db: Db, env: Env): WorkspaceSource {
  const app = async () => {
    const credentials = await gitHubAppCredentials(db, sealingKeysFrom(env));
    return credentials ? gitHubApp(credentials) : null;
  };
  return {
    mode: "clone",
    async access(repo: RepoFullName): Promise<RepoAccess> {
      const github = await app();
      if (!github) return { kind: "blocked", outcome: "failed_no_github_app" };
      try {
        await github.installationId(repo);
        return { kind: "granted" };
      } catch (error) {
        if (error instanceof GitHubError && error.status === 404) return { kind: "blocked", outcome: "failed_github_not_installed" };
        throw error;
      }
    },
    async mint(repo: RepoFullName): Promise<CloneCredential> {
      const github = await app();
      if (!github) throw new Refused("the GitHub App was removed before the clone");
      const { cloneUrl, token } = await cloneAccess(github, repo);
      return { cloneUrl, token, revoke: () => github.revoke(token) };
    },
  };
}

/** The reactor passes REACTOR_READ_RETRY: it waits out no rate limit in the run, since its outage path retries in a minute. */
export const REACTOR_READ_RETRY: RetryPolicy = { ...RATE_LIMIT_RETRY, attempts: 1 };

const RATE_LIMIT_WAITS_MS = 5 * 60_000;

/** Waits out GitHub's rate limits, at most `totalMs` over all the calls that share it, so a run with many calls still ends in one function call. */
export function sharedRetry(totalMs = RATE_LIMIT_WAITS_MS, base: RetryPolicy = RATE_LIMIT_RETRY): RetryPolicy {
  let left = totalMs;
  return {
    ...base,
    get maxWaitMs() {
      return Math.min(base.maxWaitMs, left);
    },
    async sleep(ms) {
      left -= ms;
      await base.sleep(ms);
    },
  };
}

export async function readerOf(db: Db, env: Env, retry: RetryPolicy) {
  const credentials = await gitHubAppCredentials(db, sealingKeysFrom(env));
  return credentials ? prReader(credentials, gitHubFetch(env), retry) : null;
}

export interface RunOptions {
  crash: CrashHook;
  workspace?: WorkspaceSource["mode"];
  /** How long to wait for the schema; `schemaWaitMs` of the task this run serves. */
  schemaWaitMs?: number;
}

async function turnDepsOf(db: Db, platform: Platform, { crash, workspace = "clone" }: RunOptions, context: TaskContext): Promise<TurnDeps> {
  const { env, tasks, slice } = context;
  const sealingKeys = sealingKeysFrom(env);
  return {
    db,
    sandboxes: await platform.sandboxes(),
    provisionHash: platform.image.hash,
    tasks,
    maxRunning: (await loadSettings(db)).maxRunning,
    networkPolicy: jobEgress(),
    sandboxEnv: {},
    gateway: { key: gatewayKeyOf(env) },
    connections: connectionStore(db, sealingKeys),
    repoSecrets: (repo) => unsealRepoSecrets(db, sealingKeys, repo),
    driver: driverOf(context),
    workspace: { rootInSandbox: "/workspace", user: "runner" },
    source: workspace === "clone" ? cloneSource(db, env) : { mode: "scratch" },
    crash,
    slice,
    clock: () => new Date(),
    timings: TURN_TIMINGS,
    log,
  };
}

export async function withTurnDeps<T>(context: TaskContext, options: RunOptions, run: (deps: TurnDeps) => Promise<T>): Promise<T> {
  const platform = platformOf(context.env, "FACTORY_ENCRYPTION_KEY");
  await platform.sandboxes();
  return withDatabase(context.env, 3, options.schemaWaitMs ?? BRIEF_SCHEMA_WAIT_MS, async (db) => run(await turnDepsOf(db, platform, options, context)));
}

export async function withPrDeps<T>(context: TaskContext, run: (deps: PrDeps) => Promise<T>): Promise<T> {
  const { env, tasks } = context;
  const platform = platformOf(env);
  const retry = sharedRetry();
  return withDatabase(env, 2, schemaWaitMs("openPr"), async (db) =>
    run({
      db,
      tasks,
      sandboxes: await platform.sandboxes(),
      driver: driverOf(context),
      async pullRequests(turn, handed) {
        const keys = sealingKeysFrom(env);
        const credentials = await gitHubAppCredentials(db, keys);
        return credentials ? pullRequests(gitHubApp(credentials), fetch, { secrets: await jobPrSecrets(db, keys, turn, handed), retry }) : null;
      },
      prReader: () => readerOf(db, env, retry),
      crash: () => {},
      log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "pr", msg, ...fields })),
    }),
  );
}

export interface SandboxWiring {
  db: Db;
  tasks: TaskStarter;
  sandboxes: SandboxClient;
  driver: DriverHostOptions;
}

export interface JobWiring extends SandboxWiring {
  /** advanceJob follows a stopped turn itself (its runTurn run was cancelled), so it carries what runTurn's loop needs. */
  turnDeps: () => Promise<TurnDeps>;
  prReader: () => Promise<PrReader | null>;
  slice: SliceClock;
}

export async function jobDepsOf(wiring: JobWiring, runId: string, crash: JobCrashHook, env: Env): Promise<JobDeps> {
  const host = (sandboxId: Parameters<typeof driverHost>[1]) => driverHost(wiring.sandboxes, sandboxId, wiring.driver);
  let reader: Promise<PrReader | null> | undefined;
  const prReader = () => (reader ??= wiring.prReader());
  return {
    db: wiring.db,
    runId,
    tasks: wiring.tasks,
    maxRunning: (await loadSettings(wiring.db)).maxRunning,
    keptSandboxMs: keptSandboxMs(env, JOB_LIMITS.keptSandboxMs),
    sandboxes: wiring.sandboxes,
    deliverControl: (sandboxId, turn, message) => host(sandboxId).control(turn, message),
    stopCommand: (sandboxId, id) => host(sandboxId).stopCommand(id),
    followTurn: async (turn) => runTurn(await wiring.turnDeps(), turn, { runId: `advanceJob:${turn}`, last: false }),
    prReader,
    links: sourceLinks(wiring.db, { github: prReader, linear: () => linearConnection(wiring.db, sealingKeysFrom(env), { endpoint: linearEndpoint(env) }) }),
    publicUrl: async () => env.BETTER_AUTH_URL ?? null,
    crash,
    slice: wiring.slice,
    clock: () => new Date(),
    sleep: (ms) => sleep(ms),
    log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "reactor", msg, ...fields })),
  };
}

export function commandDepsOf(wiring: SandboxWiring, crash: CommandCrashHook): CommandDeps {
  const host = (sandboxId: Parameters<typeof driverHost>[1]) => driverHost(wiring.sandboxes, sandboxId, wiring.driver);
  return {
    db: wiring.db,
    tasks: wiring.tasks,
    sandboxes: wiring.sandboxes,
    exec: (sandboxId, command, onData) => host(sandboxId).execCommand(command.id, command.workspace, command.text, onData),
    stop: (sandboxId, id) => host(sandboxId).stopCommand(id),
    crash,
    clock: () => new Date(),
    log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "command", msg, ...fields })),
  };
}

export async function withJobDeps<T>(context: TaskContext, runId: string, crash: JobCrashHook, run: (deps: JobDeps) => Promise<T>): Promise<T> {
  const { env, tasks, slice } = context;
  const platform = platformOf(env, "FACTORY_ENCRYPTION_KEY");
  return withDatabase(env, 2, schemaWaitMs("advanceJob"), async (db) => {
    const wiring: JobWiring = {
      db,
      tasks,
      sandboxes: await platform.sandboxes(),
      driver: driverOf(context),
      slice,
      turnDeps: () => turnDepsOf(db, platform, { crash: noCrash }, context),
      prReader: () => readerOf(db, env, REACTOR_READ_RETRY),
    };
    return run(await jobDepsOf(wiring, runId, crash, env));
  });
}

/** A runChecks run needs what a turn's run needs to make a sandbox, fetch the repo and run its setup. */
export function withChecksDeps<T>(context: TaskContext, crash: ChecksDeps["crash"], run: (deps: ChecksDeps) => Promise<T>): Promise<T> {
  return withTurnDeps(context, { crash: noCrash, schemaWaitMs: schemaWaitMs("runChecks") }, (deps) => run({ ...deps, crash }));
}

export async function withCommandDeps<T>(context: TaskContext, crash: CommandCrashHook, run: (deps: CommandDeps) => Promise<T>): Promise<T> {
  const platform = platformOf(context.env);
  return withDatabase(context.env, 2, schemaWaitMs("runCommand"), async (db) => run(commandDepsOf({ db, tasks: context.tasks, sandboxes: await platform.sandboxes(), driver: driverOf(context) }, crash)));
}

export async function withConfigureWebhookDeps<T>({ env }: Pick<TaskContext, "env">, run: (deps: ConfigureWebhookDeps) => Promise<T>): Promise<T> {
  required(env, "DATABASE_URL", "FACTORY_ENCRYPTION_KEY");
  const publicUrl = publicUrlOf(env);
  return withDatabase(env, 2, schemaWaitMs("configureWebhook"), (db) => run({ db, keys: sealingKeysFrom(env), publicUrl }));
}

export async function withConnectLinearDeps<T>({ env }: Pick<TaskContext, "env">, run: (deps: ConnectLinearDeps) => Promise<T>): Promise<T> {
  required(env, "DATABASE_URL", "FACTORY_ENCRYPTION_KEY");
  const publicUrl = publicUrlOf(env);
  return withDatabase(env, 1, schemaWaitMs("connectLinear"), (db) => run({ db, keys: sealingKeysFrom(env), publicUrl, endpoint: linearEndpoint(env) }));
}

export async function withConnectSlackDeps<T>({ env }: Pick<TaskContext, "env">, run: (deps: ConnectSlackDeps) => Promise<T>): Promise<T> {
  required(env, "DATABASE_URL", "FACTORY_ENCRYPTION_KEY");
  return withDatabase(env, 1, schemaWaitMs("connectSlack"), (db) => run({ db, keys: sealingKeysFrom(env) }));
}

export async function withSlackSyncDeps<T>({ env }: Pick<TaskContext, "env">, runId: string, run: (deps: SlackSyncDeps) => Promise<T>): Promise<T> {
  required(env, "DATABASE_URL", "FACTORY_ENCRYPTION_KEY");
  const baseUrl = publicUrlOf(env);
  return withDatabase(env, 1, schemaWaitMs("slackSync"), (db) =>
    run({
      db,
      keys: sealingKeysFrom(env),
      baseUrl,
      clock: () => new Date(),
      runId,
      log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "slack", msg, ...fields })),
    }),
  );
}

export async function withSyncRepoDeps<T>({ env, tasks }: TaskContext, run: (deps: SyncRepoDeps) => Promise<T>): Promise<T> {
  const platform = platformOf(env, "FACTORY_ENCRYPTION_KEY");
  const retry = sharedRetry();
  return withDatabase(env, 1, schemaWaitMs("syncRepo"), async (db) =>
    run({ db, prReader: () => readerOf(db, env, retry), clock: () => new Date(), tasks, provisionHash: platform.image.hash }),
  );
}

/** A warm build makes a sandbox, clones main and runs its setup as a turn's run does; the run's id holds the lease. */
export function withWarmBuildDeps<T>(context: TaskContext, owner: string, run: (deps: WarmBuildDeps) => Promise<T>): Promise<T> {
  return withTurnDeps(context, { crash: noCrash, schemaWaitMs: schemaWaitMs("buildWarmSnapshot") }, (deps) => run({ ...deps, owner }));
}

export async function withGitHubApp<T>({ env }: Pick<TaskContext, "env">, run: (credentials: AppCredentials) => Promise<T>): Promise<T> {
  required(env, "DATABASE_URL", "FACTORY_ENCRYPTION_KEY");
  return withDatabase(env, 1, BRIEF_SCHEMA_WAIT_MS, async (db) => {
    const credentials = await gitHubAppCredentials(db, sealingKeysFrom(env));
    if (!credentials) throw new Refused("no GitHub App is set up");
    return run(credentials);
  });
}

export async function withReconcileDeps<T>({ env, tasks }: TaskContext, run: (deps: ReconcileDeps) => Promise<T>): Promise<T> {
  const platform = platformOf(env);
  return withDatabase(env, 2, schemaWaitMs("reconcile"), async (db) =>
    run({
      db,
      tasks,
      sandboxes: await platform.sandboxes(),
      provisionHash: platform.image.hash,
      clock: () => new Date(),
      log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "reconcile", msg, ...fields })),
    }),
  );
}

export async function withRetentionDeps<T>({ env }: Pick<TaskContext, "env">, run: (deps: RetentionDeps) => Promise<T>): Promise<T> {
  required(env, "DATABASE_URL");
  const policy = retentionPolicy(env);
  return withDatabase(env, 2, schemaWaitMs("retention"), (db) => run({ db, policy, log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "retention", msg, ...fields })) }));
}

export async function withIngestDeps<T>({ env, tasks }: TaskContext, run: (deps: IngestSourceDeps) => Promise<T>): Promise<T> {
  required(env, "DATABASE_URL", "FACTORY_ENCRYPTION_KEY");
  const retry = sharedRetry();
  return withDatabase(env, 2, schemaWaitMs("ingestSource"), async (db) =>
    run({
      db,
      tasks: async () => tasks,
      settings: await loadSettings(db),
      links: sourceLinks(db, { github: () => readerOf(db, env, retry), linear: () => linearConnection(db, sealingKeysFrom(env), { endpoint: linearEndpoint(env) }) }),
      log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "sources", msg, ...fields })),
    }),
  );
}

const LOGIN_POLL_MS = 500;

export async function withLoginDeps<T>({ env, slice }: TaskContext, run: (deps: LoginDeps) => Promise<T>): Promise<T> {
  const platform = platformOf(env, "FACTORY_ENCRYPTION_KEY");
  return withDatabase(env, 1, schemaWaitMs("connectLogin"), async (db) =>
    run({
      db,
      keys: sealingKeysFrom(env),
      sandboxes: await platform.sandboxes(),
      provisionHash: platform.image.hash,
      slice,
      clock: () => new Date(),
      pollMs: LOGIN_POLL_MS,
      log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "login", msg, ...fields })),
    }),
  );
}
