import { BRIEF_SCHEMA_WAIT_MS, HARNESSES, JOB_LIMITS, keptSandboxMs, LLM_TOKEN_PATTERN, type ProviderId, retentionPolicy, type RepoFullName, schemaWaitMs, type TaskStarter, type TurnId } from "@factory/core";
import {
  awaitSchema,
  connectionMethod,
  createDatabase,
  directAddress,
  type Db,
  gitHubAppCredentials,
  harnessOfTurn,
  llmTurnToken,
  loadSettings,
  type SealingKeys,
  sealingKeysFrom,
  unsealConnection,
  unsealRepoSecrets,
  writeBackLogin,
} from "@factory/db";
import { authSecretValues, driverHost, type DriverHostOptions, fingerprintOf, type HandedSecret } from "@factory/driver/host";
import { setTimeout as sleep } from "node:timers/promises";
import { type AppCredentials, cloneAccess, gitHubApp, GitHubError, gitHubFetch, prReader, type PrReader, pullRequests, RATE_LIMIT_RETRY, type RetryPolicy, type Secret } from "@factory/github";
import { linearEndpoint } from "@factory/sources/link";
import { linearConnection, sourceLinks } from "./sources/links";
import { baseProvision, connectPlatform, type NetworkPolicy, type Platform, type SandboxClient } from "@factory/sandbox";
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
import type { SpikeLensDeps } from "./ops/spike-lens";
import { type CrashHook, noCrash } from "./turn/crash";
import { runTurn } from "./turn/run-turn";
import { Refused } from "./failure";
import { authOf } from "./turn/connection";
import { type CloneCredential, type ConnectionStore, type RepoAccess, TURN_TIMINGS, type TurnDeps, type WorkspaceSource } from "./turn/deps";

type Env = Record<string, string | undefined>;

export const jobEgress = (llmBaseUrl: string): NetworkPolicy => ({ type: "allow-list", hosts: [new URL(llmBaseUrl).hostname, "registry.npmjs.org", "github.com", "codeload.github.com"] });

export const llmBaseUrl = (publicUrl: string) => new URL("/api/llm", publicUrl).toString();

export type ProviderSecrets = { provider: ProviderId; values: readonly HandedSecret[] };

export const prSecrets = (keys: SealingKeys, turn: TurnId, credential: ProviderSecrets | null = null): Secret[] => [
  { name: "ANTHROPIC_AUTH_TOKEN", value: llmTurnToken(keys, turn) },
  { name: "a turn's model token", pattern: LLM_TOKEN_PATTERN },
  ...(credential ? credentialSecrets(`the ${HARNESSES[credential.provider].label} credential`, credential.values) : []),
];

function credentialSecrets(name: string, values: readonly HandedSecret[]): Secret[] {
  const held = new Set(values.flatMap((value) => (typeof value === "string" ? [value] : [])));
  const heldHashes = new Set([...held].map((value) => fingerprintOf(value).sha256));
  const spent = new Map(values.flatMap((value) => (typeof value === "string" || heldHashes.has(value.sha256) ? [] : [[value.sha256, value] as const])));
  return [...[...held].map((value) => ({ name, value })), ...[...spent.values()].map((fingerprint) => ({ name, fingerprint }))];
}

export async function jobPrSecrets(db: Db, keys: SealingKeys, turn: TurnId, handed: readonly HandedSecret[]): Promise<Secret[]> {
  const harness = await harnessOfTurn(db, turn);
  const opened = await unsealConnection(db, keys, harness);
  return prSecrets(keys, turn, { provider: harness, values: [...handed, ...(opened ? authSecretValues(authOf(opened.secret)) : [])] });
}

export const connectionStore = (db: Db, keys: SealingKeys): ConnectionStore => ({
  method: (provider) => connectionMethod(db, provider),
  open: (provider) => unsealConnection(db, keys, provider),
  writeBack: (provider, authFile, readAt) => writeBackLogin(db, keys, provider, authFile, readAt),
});

const LLM_SETTLE_MS = 15_000;

const SERVICE = "the Workflow service";

const required = (env: Env, ...names: string[]) => {
  const missing = names.filter((name) => !env[name]);
  if (missing.length) throw new Error(`${SERVICE} needs ${missing.join(", ")} in its environment`);
};

const platformOf = (env: Env, ...alsoNeeds: string[]): Platform => connectPlatform(env, SERVICE, ["DATABASE_URL", ...alsoNeeds]);

const log = (msg: string, fields: Record<string, unknown> = {}) => console.error(JSON.stringify({ level: "info", component: "turn", msg, ...fields }));

/** Web's pre-deploy command migrates; the two services deploy apart, so a task waits for the schema its code expects. */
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

export async function readerOf(db: Db, env: Env, retry: RetryPolicy = RATE_LIMIT_RETRY) {
  const credentials = await gitHubAppCredentials(db, sealingKeysFrom(env));
  return credentials ? prReader(credentials, gitHubFetch(env), retry) : null;
}

export interface RunOptions {
  crash: CrashHook;
  workspace?: WorkspaceSource["mode"];
  /** How long to wait for the schema; `schemaWaitMs` of the task this run serves. */
  schemaWaitMs?: number;
}

async function turnDepsOf(db: Db, platform: Platform, { crash, workspace = "clone" }: RunOptions, env: Env): Promise<TurnDeps> {
  const sealingKeys = sealingKeysFrom(env);
  const baseUrl = llmBaseUrl(await platform.publicUrl());
  return {
    db,
    sandboxes: await platform.sandboxes(),
    groupId: await platform.groupId(),
    provisionHash: baseProvision().hash,
    tasks: await platform.tasks(),
    maxRunning: (await loadSettings(db)).maxRunning,
    networkPolicy: jobEgress(baseUrl),
    sandboxEnv: {},
    llm: { baseUrl, tokenFor: (turn) => llmTurnToken(sealingKeys, turn), openCallWaitMs: LLM_SETTLE_MS },
    connections: connectionStore(db, sealingKeys),
    repoSecrets: (repo) => unsealRepoSecrets(db, sealingKeys, repo),
    driver: {},
    workspace: { rootInSandbox: "/workspace", user: "runner" },
    source: workspace === "clone" ? cloneSource(db, env) : { mode: "scratch" },
    crash,
    clock: () => new Date(),
    timings: TURN_TIMINGS,
    log,
  };
}

export async function withTurnDeps<T>(options: RunOptions, run: (deps: TurnDeps) => Promise<T>, env: Env = process.env): Promise<T> {
  const platform = platformOf(env, "FACTORY_ENCRYPTION_KEY");
  await platform.publicUrl();
  await platform.sandboxes();
  return withDatabase(env, 3, options.schemaWaitMs ?? BRIEF_SCHEMA_WAIT_MS, async (db) => run(await turnDepsOf(db, platform, options, env)));
}

export async function withPrDeps<T>(run: (deps: PrDeps) => Promise<T>, env: Env = process.env): Promise<T> {
  const platform = platformOf(env);
  return withDatabase(env, 2, schemaWaitMs("openPr"), async (db) =>
    run({
      db,
      tasks: await platform.tasks(),
      sandboxes: await platform.sandboxes(),
      driver: {},
      async pullRequests(turn, handed) {
        const keys = sealingKeysFrom(env);
        const credentials = await gitHubAppCredentials(db, keys);
        return credentials ? pullRequests(gitHubApp(credentials), fetch, { secrets: await jobPrSecrets(db, keys, turn, handed) }) : null;
      },
      prReader: () => readerOf(db, env),
      crash: () => {},
      log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "pr", msg, ...fields })),
    }),
  );
}

export interface SandboxWiring {
  db: Db;
  tasks: TaskStarter;
  sandboxes: SandboxClient;
  driver?: DriverHostOptions;
}

export interface JobWiring extends SandboxWiring {
  /** advanceJob follows a stopped turn itself (its runTurn run was cancelled), so it carries what runTurn's loop needs. */
  turnDeps: () => Promise<TurnDeps>;
  prReader: () => Promise<PrReader | null>;
  /** Absent in local dev, where only `FACTORY_PUBLIC_URL` names the dashboard. */
  publicUrl?: () => Promise<string | null>;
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
    llmSettleMs: LLM_SETTLE_MS,
    sandboxes: wiring.sandboxes,
    deliverControl: (sandboxId, turn, message) => host(sandboxId).control(turn, message),
    stopCommand: (sandboxId, id) => host(sandboxId).stopCommand(id),
    async followTurn(turn) {
      await runTurn(await wiring.turnDeps(), turn, { runId: `advanceJob:${turn}`, last: false });
    },
    prReader,
    links: sourceLinks(wiring.db, { github: prReader, linear: () => linearConnection(wiring.db, sealingKeysFrom(env), { endpoint: linearEndpoint(env) }) }),
    publicUrl: wiring.publicUrl ?? (async () => env.FACTORY_PUBLIC_URL ?? null),
    crash,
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
    exec: (sandboxId, command, onData) => host(sandboxId).execCommand(command.id, command.workspace, command.text, onData),
    stop: (sandboxId, id) => host(sandboxId).stopCommand(id),
    crash,
    clock: () => new Date(),
    log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "command", msg, ...fields })),
  };
}

export async function withJobDeps<T>(runId: string, crash: JobCrashHook, run: (deps: JobDeps) => Promise<T>, env: Env = process.env): Promise<T> {
  const platform = platformOf(env, "FACTORY_ENCRYPTION_KEY");
  return withDatabase(env, 2, schemaWaitMs("advanceJob"), async (db) => {
    let publicUrl: Promise<string | null> | undefined;
    const wiring: JobWiring = {
      db,
      tasks: await platform.tasks(),
      sandboxes: await platform.sandboxes(),
      turnDeps: () => turnDepsOf(db, platform, { crash: noCrash }, env),
      prReader: () => readerOf(db, env, REACTOR_READ_RETRY),
      publicUrl: () => (publicUrl ??= platform.publicUrl().catch(() => null)),
    };
    return run(await jobDepsOf(wiring, runId, crash, env));
  });
}

/** A runChecks run needs what a turn's run needs to make a sandbox, fetch the repo and run its setup. */
export function withChecksDeps<T>(crash: ChecksDeps["crash"], run: (deps: ChecksDeps) => Promise<T>, env: Env = process.env): Promise<T> {
  return withTurnDeps({ crash: noCrash, schemaWaitMs: schemaWaitMs("runChecks") }, (deps) => run({ ...deps, crash }), env);
}

export async function withCommandDeps<T>(crash: CommandCrashHook, run: (deps: CommandDeps) => Promise<T>, env: Env = process.env): Promise<T> {
  const platform = platformOf(env);
  return withDatabase(env, 2, schemaWaitMs("runCommand"), async (db) => run(commandDepsOf({ db, tasks: await platform.tasks(), sandboxes: await platform.sandboxes() }, crash)));
}

export async function withConfigureWebhookDeps<T>(run: (deps: ConfigureWebhookDeps) => Promise<T>, env: Env = process.env): Promise<T> {
  const publicUrl = await platformOf(env, "FACTORY_ENCRYPTION_KEY").publicUrl();
  return withDatabase(env, 2, schemaWaitMs("configureWebhook"), (db) => run({ db, keys: sealingKeysFrom(env), publicUrl }));
}

export async function withConnectLinearDeps<T>(run: (deps: ConnectLinearDeps) => Promise<T>, env: Env = process.env): Promise<T> {
  const publicUrl = await platformOf(env, "FACTORY_ENCRYPTION_KEY").publicUrl();
  return withDatabase(env, 1, schemaWaitMs("connectLinear"), (db) => run({ db, keys: sealingKeysFrom(env), publicUrl, endpoint: linearEndpoint(env) }));
}

export async function withConnectSlackDeps<T>(run: (deps: ConnectSlackDeps) => Promise<T>, env: Env = process.env): Promise<T> {
  required(env, "DATABASE_URL", "FACTORY_ENCRYPTION_KEY");
  return withDatabase(env, 1, schemaWaitMs("connectSlack"), (db) => run({ db, keys: sealingKeysFrom(env) }));
}

export async function withSlackSyncDeps<T>(runId: string, run: (deps: SlackSyncDeps) => Promise<T>, env: Env = process.env): Promise<T> {
  const baseUrl = await platformOf(env, "FACTORY_ENCRYPTION_KEY").publicUrl();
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

/** The base snapshot jobs start from: the shipped script's hash in the group job sandboxes run in. */
const baseTargetOf = (platform: Platform) => async () => ({ provisionHash: baseProvision().hash, groupId: await platform.groupId() });

export async function withSyncRepoDeps<T>(run: (deps: SyncRepoDeps) => Promise<T>, env: Env = process.env): Promise<T> {
  const platform = platformOf(env, "FACTORY_ENCRYPTION_KEY");
  return withDatabase(env, 1, schemaWaitMs("syncRepo"), async (db) =>
    run({ db, prReader: () => readerOf(db, env), clock: () => new Date(), tasks: await platform.tasks(), baseTarget: baseTargetOf(platform) }),
  );
}

/** A warm build makes a sandbox, clones main and runs its setup as a turn's run does; the run's id holds the lease. */
export function withWarmBuildDeps<T>(owner: string, run: (deps: WarmBuildDeps) => Promise<T>, env: Env = process.env): Promise<T> {
  return withTurnDeps({ crash: noCrash, schemaWaitMs: schemaWaitMs("buildWarmSnapshot") }, (deps) => run({ ...deps, owner }), env);
}

export async function withGitHubApp<T>(run: (credentials: AppCredentials) => Promise<T>, env: Env = process.env): Promise<T> {
  required(env, "DATABASE_URL", "FACTORY_ENCRYPTION_KEY");
  return withDatabase(env, 1, BRIEF_SCHEMA_WAIT_MS, async (db) => {
    const credentials = await gitHubAppCredentials(db, sealingKeysFrom(env));
    if (!credentials) throw new Refused("no GitHub App is set up");
    return run(credentials);
  });
}

export async function withReconcileDeps<T>(run: (deps: ReconcileDeps) => Promise<T>, env: Env = process.env): Promise<T> {
  const platform = platformOf(env);
  return withDatabase(env, 2, schemaWaitMs("reconcile"), async (db) =>
    run({
      db,
      tasks: await platform.tasks(),
      sandboxes: await platform.sandboxes(),
      baseTarget: baseTargetOf(platform),
      configuredGroup: platform.configuredGroup,
      clock: () => new Date(),
      log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "reconcile", msg, ...fields })),
    }),
  );
}

export async function withRetentionDeps<T>(run: (deps: RetentionDeps) => Promise<T>, env: Env = process.env): Promise<T> {
  required(env, "DATABASE_URL");
  const policy = retentionPolicy(env);
  return withDatabase(env, 2, schemaWaitMs("retention"), (db) => run({ db, policy, log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "retention", msg, ...fields })) }));
}

export async function withIngestDeps<T>(run: (deps: IngestSourceDeps) => Promise<T>, env: Env = process.env): Promise<T> {
  const platform = platformOf(env, "FACTORY_ENCRYPTION_KEY");
  return withDatabase(env, 2, schemaWaitMs("ingestSource"), async (db) =>
    run({
      db,
      tasks: platform.tasks,
      settings: await loadSettings(db),
      links: sourceLinks(db, { github: () => readerOf(db, env), linear: () => linearConnection(db, sealingKeysFrom(env), { endpoint: linearEndpoint(env) }) }),
      log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "sources", msg, ...fields })),
    }),
  );
}

export async function withSpikeLensDeps<T>(run: (deps: SpikeLensDeps) => Promise<T>, env: Env = process.env): Promise<T> {
  const platform = platformOf(env);
  return withDatabase(env, 1, BRIEF_SCHEMA_WAIT_MS, async (db) => run({ db, api: await platform.sandboxApi(), sandboxes: await platform.sandboxes(), clock: () => new Date() }));
}

const LOGIN_POLL_MS = 500;

export async function withLoginDeps<T>(run: (deps: LoginDeps) => Promise<T>, env: Env = process.env): Promise<T> {
  const platform = platformOf(env, "FACTORY_ENCRYPTION_KEY");
  return withDatabase(env, 1, schemaWaitMs("connectLogin"), async (db) =>
    run({
      db,
      keys: sealingKeysFrom(env),
      sandboxes: await platform.sandboxes(),
      groupId: await platform.groupId(),
      provisionHash: baseProvision().hash,
      clock: () => new Date(),
      pollMs: LOGIN_POLL_MS,
      log: (msg, fields = {}) => console.error(JSON.stringify({ level: "info", component: "login", msg, ...fields })),
    }),
  );
}
