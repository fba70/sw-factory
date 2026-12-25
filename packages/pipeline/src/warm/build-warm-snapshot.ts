import { done, type ProvisionHash, recipeEgress, RepoFullName, requiredEnv, resumeIn, type SandboxId, type SliceEnd, snapshotBuildState, type TaskStarter, warmBuildKey } from "@factory/core";
import {
  abandonStaleWarmSnapshotBuild,
  claimWarmSnapshotBuild,
  type Db,
  getWarmSnapshotBuild,
  loadPinnedRecipe,
  loadWarmTarget,
  markWarmSnapshotFailed,
  markWarmSnapshotReady,
  markWarmSnapshotsDeleted,
  readyWarmSnapshotForKey,
  recordWarmBuilderSandbox,
  retireOtherWarmSnapshots,
  retireWarmSnapshot,
  type UndeletedWarmSnapshot,
  type WarmBuildLease,
  type WarmBuildPlan,
  warmKeyFor,
  warmSnapshotStatuses,
  type WarmTarget,
} from "@factory/db";
import { FACTORY_ROOT } from "@factory/driver/host";
import type { NetworkPolicy, SandboxClient } from "@factory/sandbox";
import { z } from "zod";
import { Refused } from "../failure";
import { withHosts } from "../turn/connection";
import type { TurnDeps } from "../turn/deps";
import { ALIVE, type CheckoutDeps, checkoutCommit } from "../turn/ensure-sandbox";
import { type SetupDeps, setupWorkspace } from "../turn/setup-workspace";
import { BUILD_LEASE, BUILDER_TIMEOUT_SECONDS, keepLease, message, terminateBuilder, usableReady } from "./build-lease";

export const BuildWarmSnapshotInput = z.strictObject({ repo: RepoFullName, rebuild: z.boolean().default(false) });
export type BuildWarmSnapshotInput = z.infer<typeof BuildWarmSnapshotInput>;

export type WarmBuildDeps = Pick<TurnDeps, "db" | "sandboxes" | "provisionHash" | "driver" | "workspace" | "source" | "timings" | "slice" | "clock" | "log"> & {
  /** The run's id: its next slice finds its own lease and goes on with that build. */
  owner: string;
  lease?: typeof BUILD_LEASE;
};

export type WarmBuildResult =
  | { outcome: "existing" | "busy"; buildId: string; warmKey: string }
  | { outcome: "built"; buildId: string; warmKey: string; snapshotId: string; retired: number; deleted: number };

const BUILDER_EGRESS: NetworkPolicy = { type: "allow-list", hosts: ["registry.npmjs.org", "github.com", "codeload.github.com", "objects.githubusercontent.com", "deb.debian.org"] };
/** The checkout's name under the workspace root, and so the name of setup's files: the builder runs nothing else. */
const CHECKOUT = "warm";
const SCAN_TIMEOUT_MS = 5 * 60_000;
const TOKEN_FOUND_EXIT = 3;

const q = (arg: string) => `'${arg.replaceAll("'", `'\\''`)}'`;

const planOf = (provisionHash: ProvisionHash, target: WarmTarget): WarmBuildPlan => ({
  repo: target.repo,
  warmKey: warmKeyFor({ provisionHash, recipeHash: target.recipeHash, warmFiles: target.warmFiles }),
  recipeHash: target.recipeHash,
  provisionHash,
  mainSha: target.mainSha,
});

/**
 * One slice of making sure the repo has a ready warm snapshot for main's current warm key: the agent image after the
 * recipe's setup ran on main without secrets, with the checkout removed and the toolchains and caches kept. A key that is
 * ready returns it; a build of the same key already running is left to finish. A build of an older key holds the repo's one
 * building slot, so this run waits, then builds whatever key main has by then. A build this run began before is finished
 * first, whatever main has now. `rebuild` builds again over a ready key.
 */
export async function buildWarmSnapshot(deps: WarmBuildDeps, { repo, rebuild }: BuildWarmSnapshotInput): Promise<SliceEnd<WarmBuildResult>> {
  const { db, sandboxes, log } = deps;
  const timings = deps.lease ?? BUILD_LEASE;
  if (deps.source.mode !== "clone") throw new Refused("a warm snapshot clones main from GitHub, which a scratch workspace has no access to");
  for (;;) {
    const target = await loadWarmTarget(db, repo);
    if (!target) throw new Refused(`${repo} has no recipe whose warm files were read; Refresh recipe on /repos reads main again`);
    const plan = planOf(deps.provisionHash, target);
    const claim = await claimWarmSnapshotBuild(db, plan, deps.owner, { rebuild });
    if (claim.kind === "claimed") return buildClaimed(deps, claim.lease, claim.adopted ? await planOfBuild(db, claim.lease) : plan, timings.heartbeatMs);
    if (!rebuild) {
      const existing = await usableReady(sandboxes, { find: () => readyWarmSnapshotForKey(db, plan), retire: (id) => retireWarmSnapshot(db, id) }, log);
      if (existing) return done({ outcome: "existing", buildId: existing.id, warmKey: plan.warmKey });
    }
    if (claim.kind === "settled") continue;
    if (claim.build.warmKey === plan.warmKey) return done({ outcome: "busy", buildId: claim.build.id, warmKey: plan.warmKey });
    const abandoned = await abandonStaleWarmSnapshotBuild(db, repo, timings.staleMs);
    if (abandoned) {
      log("abandoned a stale warm snapshot build", { buildId: abandoned.id, repo });
      await terminateBuilder(sandboxes, abandoned.id, log);
      continue;
    }
    log("another warm snapshot build of the repo is running, waiting", { repo, buildId: claim.build.id, warmKey: claim.build.warmKey });
    return resumeIn(timings.pollMs);
  }
}

async function planOfBuild(db: Db, lease: WarmBuildLease): Promise<WarmBuildPlan> {
  const build = await getWarmSnapshotBuild(db, lease.id);
  if (!build) throw new Error(`warm snapshot build ${lease.id} has no row`);
  return build;
}

async function buildClaimed(deps: WarmBuildDeps, lease: WarmBuildLease, plan: WarmBuildPlan, heartbeatMs: number): Promise<SliceEnd<WarmBuildResult>> {
  const { db, sandboxes, log } = deps;
  const held = keepLease(db, lease, `warm_snapshot.heartbeat repo=${plan.repo} key=${plan.warmKey}`, heartbeatMs, log);
  let paused = false;
  try {
    const prepared = await prepareBuilder(deps, lease, plan, held.signal);
    held.signal.throwIfAborted();
    if (prepared.kind === "continue") {
      paused = true;
      return prepared;
    }
    const captured = await sandboxes.snapshot(prepared.value);
    const ready = await markWarmSnapshotReady(db, lease, captured.id);
    const retired = await retireOtherWarmSnapshots(db, ready);
    const deleted = await deleteWarmSnapshots(deps, retired);
    log("warm snapshot ready", { repo: plan.repo, buildId: lease.id, warmKey: plan.warmKey, mainSha: plan.mainSha, snapshotId: ready.snapshotId, sizeBytes: captured.sizeBytes, retired: retired.length, deleted });
    return done({ outcome: "built", buildId: lease.id, warmKey: plan.warmKey, snapshotId: ready.snapshotId, retired: retired.length, deleted });
  } catch (error) {
    await markWarmSnapshotFailed(db, lease, message(error)).catch((storeError: unknown) => log("could not settle the failed build", { buildId: lease.id, error: message(storeError) }));
    throw error;
  } finally {
    held.stop();
    if (!paused) await terminateBuilder(sandboxes, lease.id, log);
  }
}

const clonedMarker = (deps: Pick<WarmBuildDeps, "driver">) => `${deps.driver.root ?? FACTORY_ROOT}/warm-cloned`;

/**
 * A builder that holds everything the snapshot should. The clone, its token and the scan for that token begin and end in one
 * slice, since the token is kept nowhere; the marker says they did, and a builder without it is made again. Then setup
 * runs, for as many slices as it takes, and its files and the checkout are removed.
 */
async function prepareBuilder(deps: WarmBuildDeps, lease: WarmBuildLease, plan: WarmBuildPlan, signal: AbortSignal): Promise<SliceEnd<SandboxId>> {
  const { db, sandboxes, log } = deps;
  const recipe = await loadPinnedRecipe(db, plan.recipeHash);
  const required = requiredEnv(recipe);
  if (required.length > 0) throw new Refused(`setup needs the required secrets ${required.join(", ")}, and a warm snapshot is built without secrets so that none is ever in an image. Jobs in this repo start from the agent image.`);
  const [left] = await sandboxes.listFirstPage({ name: lease.id, status: ALIVE });
  let sandboxId = left && (await sandboxes.exec(left.id, `test -e ${q(clonedMarker(deps))}`)).exitCode === 0 ? left.id : null;
  if (!sandboxId) {
    if (left) await terminateBuilder(sandboxes, lease.id, log);
    const sandbox = await sandboxes.create({ name: lease.id, source: { kind: "image" }, networkPolicy: withHosts(BUILDER_EGRESS, recipeEgress(recipe)), timeoutSeconds: BUILDER_TIMEOUT_SECONDS });
    sandboxId = sandbox.id;
    await recordWarmBuilderSandbox(db, lease, sandbox);
    await sandboxes.waitUntilRunning(sandboxId);
    signal.throwIfAborted();
    await cloneMain(deps, sandboxId, plan);
    if (deps.slice.leftMs() <= 0) return resumeIn(0);
  }
  signal.throwIfAborted();
  const setupDeps: SetupDeps = { ...deps, repoSecrets: async () => [], crash: () => {} };
  const setup = await setupWorkspace(setupDeps, { repo: plan.repo, key: CHECKOUT }, sandboxId, plan.recipeHash);
  if (setup.kind === "continue") return setup;
  const { result } = setup.value;
  if (!result.ok) throw new Error(`the recipe's setup failed (${result.step}), so no warm snapshot was taken:\n${result.excerpt}`);
  signal.throwIfAborted();
  const factoryRoot = deps.driver.root ?? FACTORY_ROOT;
  const root = deps.workspace.rootInSandbox;
  await sandboxes.execOrThrow(sandboxId, `rm -rf ${[`${root}/${CHECKOUT}`, `${root}/.${CHECKOUT}.fetch`, `${factoryRoot}/setup`, `${factoryRoot}/git`, `${factoryRoot}/bundles`, clonedMarker(deps)].map(q).join(" ")}`);
  return done(sandboxId);
}

/**
 * Main at the read sha, cloned with the token-file pattern, and then a look for every token minted, anywhere the image
 * keeps. The token is revoked by then; finding it still means no snapshot is taken.
 */
async function cloneMain(deps: WarmBuildDeps, sandboxId: SandboxId, plan: WarmBuildPlan): Promise<void> {
  if (deps.source.mode !== "clone") throw new Refused("a warm snapshot needs a clone source");
  const clone = deps.source;
  const minted: string[] = [];
  const checkoutDeps: CheckoutDeps = {
    ...deps,
    source: {
      ...clone,
      async mint(repo) {
        const credential = await clone.mint(repo);
        minted.push(credential.token);
        return credential;
      },
    },
  };
  const checkedOut = await checkoutCommit(checkoutDeps, sandboxId, { repo: plan.repo, jobKey: CHECKOUT, key: CHECKOUT, sha: plan.mainSha });
  if (checkedOut.kind === "blocked") throw new Refused(`main could not be fetched: ${checkedOut.outcome}`);
  await scanForTokens(deps, sandboxId, minted);
  await deps.sandboxes.execOrThrow(sandboxId, `: > ${q(clonedMarker(deps))}`);
}

/**
 * The patterns go to grep as a root-only file, never argv, and the file is removed on every exit. With no agent user (a
 * local factory) the sandbox is this machine, so only its workspace and factory root are scanned, as setup's scan does.
 */
async function scanForTokens(deps: Pick<WarmBuildDeps, "sandboxes" | "driver" | "workspace">, sandboxId: SandboxId, tokens: readonly string[]): Promise<void> {
  if (tokens.length === 0) return;
  const factoryRoot = deps.driver.root ?? FACTORY_ROOT;
  const patterns = `${factoryRoot}/warm-scan`;
  await deps.sandboxes.writeFile(sandboxId, patterns, tokens.map((t) => `${t}\n`).join(""));
  const user = deps.workspace.user;
  const places = [deps.workspace.rootInSandbox, factoryRoot, ...(user ? ["/root", "/etc", "/tmp", "/var/tmp", "/dev/shm"] : [])].map(q);
  const script = [
    "set -u",
    `patterns=${q(patterns)}`,
    `trap 'rm -f "$patterns"' EXIT`,
    `chmod 600 "$patterns"`,
    `home=${user ? `$(getent passwd ${q(user)} | cut -d: -f6)` : ""}`,
    `left=$(grep -rlsF --exclude="$(basename "$patterns")" -f "$patterns" -- ${places.join(" ")} \${home:+"$home"} 2>/dev/null || true)`,
    `if [ -n "$left" ]; then echo "$left" | head -5; exit ${TOKEN_FOUND_EXIT}; fi`,
  ].join("\n");
  const scan = await deps.sandboxes.exec(sandboxId, `bash -c ${q(script)}`, { timeoutMs: SCAN_TIMEOUT_MS });
  if (scan.exitCode === TOKEN_FOUND_EXIT) throw new Error(`the clone token was still in the builder after the clone, so no warm snapshot was taken: ${scan.stdout.trim().split("\n").join(", ")}`);
  if (scan.exitCode !== 0) throw new Error(`the scan for the clone token exited ${scan.exitCode}: ${scan.stderr.trim().slice(-500)}`);
}

/** Deletes retired snapshots on the platform and records each delete; one the platform refuses stays for reconcile to retry. */
export async function deleteWarmSnapshots(deps: { db: Db; sandboxes: Pick<SandboxClient, "deleteSnapshot">; log: WarmBuildDeps["log"] }, retired: readonly UndeletedWarmSnapshot[]): Promise<number> {
  const deleted: UndeletedWarmSnapshot["id"][] = [];
  for (const row of retired) {
    try {
      await deps.sandboxes.deleteSnapshot(row.snapshotId);
      deleted.push(row.id);
    } catch (error) {
      deps.log("could not delete a retired warm snapshot; reconcile retries", { buildId: row.id, snapshotId: row.snapshotId, error: String(error) });
    }
  }
  await markWarmSnapshotsDeleted(deps.db, deleted);
  return deleted.length;
}

export interface WarmStartDeps {
  db: Db;
  tasks: TaskStarter;
  provisionHash: ProvisionHash;
}

export type WarmStart = "ready" | "building" | "exhausted" | "started";

/**
 * Starts a build when main's current warm key has no ready or building row and fewer than three failures in a row; a
 * repeated call in the same hour reuses the key, so the platform returns the run already started.
 */
export async function ensureWarmBuild(deps: WarmStartDeps, target: WarmTarget, at: Date): Promise<WarmStart> {
  const plan = planOf(deps.provisionHash, target);
  const statuses = await warmSnapshotStatuses(deps.db, plan);
  const state = snapshotBuildState(statuses);
  if (state.kind !== "missing") return state.kind;
  await deps.tasks.start("buildWarmSnapshot", [{ repo: target.repo }], warmBuildKey(target.repo, plan.warmKey, statuses.length, at));
  return "started";
}
