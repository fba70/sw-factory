import {
  AttemptNumber,
  CHECK_STOPPED_EXITS,
  CHECK_TIMEOUT_MS,
  checkScript,
  CHECKS_ERROR_MAX,
  done,
  type EvidenceCheck,
  evidenceCheckOf,
  JobId,
  OUTPUT_KEEP_CHARS,
  planChecks,
  type Recipe,
  recipeEgress,
  resumeIn,
  type SandboxId,
  SHA,
  secretsFile,
  type SliceEnd,
  type TaskAttempt,
  withheldFromChecksNote,
} from "@factory/core";
import { type ChecksEvidence, type ChecksRef, type ChecksTarget, checksSandboxNameOf, loadChecksTarget, loadPinnedRecipe, recordChecksFact, type SetupResult } from "@factory/db";
import { createHash } from "node:crypto";
import { z } from "zod";
import { awaitDetached, detachedState, launchDetached, readDetachedLog } from "../detached";
import { classify, Refused } from "../failure";
import { createSandbox, type WarmFor } from "../snapshot-sandbox";
import { withHosts } from "../turn/connection";
import type { TurnDeps } from "../turn/deps";
import { ALIVE, type CheckoutDeps, checkoutCommit, checkoutState } from "../turn/ensure-sandbox";
import { commandFiles, givenSecrets, recipeSecrets, type SetupDeps, type SetupEnd, setupLaunched, setupWorkspace } from "../turn/setup-workspace";

export const RunChecksInput = z.strictObject({ job: JobId, attempt: AttemptNumber, sha: z.string().regex(SHA) });
export type RunChecksInput = z.infer<typeof RunChecksInput>;

export type ChecksCrashPoint = "after-create" | "after-setup-launch" | "after-check" | "after-checks";

export type ChecksDeps = Omit<SetupDeps, "crash"> &
  CheckoutDeps &
  Pick<TurnDeps, "provisionHash" | "networkPolicy"> & { crash: (point: ChecksCrashPoint) => void | Promise<void> };

export type ChecksResult = { kind: "already" } | { kind: "recorded" | "lost_race"; passed: number; failed: number; error: string | null };

/** Long enough for every attempt of the run; the run terminates it sooner, and the sweep after this. */
const CHECKS_SANDBOX_TIMEOUT_SECONDS = 6 * 3_600;
/** How long a check's runner gives it past its own time limit, which its script enforces first. */
const CHECK_GRACE_SECONDS = 60;

/**
 * The pinned recipe's checks at one head of an attempt, in a sandbox of their own: the commit is checked out fresh,
 * setup runs, then each check, and checks.finished records what they did. The commit is the agent's code, so setup and the
 * checks get only the secrets the owner let checks read, and a failure names the ones they did not get. The commands come from
 * the recipe pinned on main, never the PR's copy. The sandbox is named from the input, so the next slice or a retry finds it
 * again with the checks that already ran, and every path that ends or throws terminates it; only a pause leaves it running.
 */
export async function runChecks(deps: ChecksDeps, ref: RunChecksInput, run: TaskAttempt): Promise<SliceEnd<ChecksResult>> {
  const target = await loadChecksTarget(deps.db, ref);
  const name = checksSandboxNameOf(ref.job, ref.attempt, ref.sha);
  let paused = false;
  try {
    if (target.finished) return done({ kind: "already" });
    // The reactor records the start only after it starts this run, so the run records it first: a head's result then always
    // follows its own start in the log, which is what tells a superseded head's late result from the current one.
    await recordChecksFact(deps.db, ref, { kind: "started", runId: run.runId });
    const checked = await evidenceOrError(deps, ref, target, name, run);
    if (checked.kind === "continue") {
      paused = true;
      return checked;
    }
    const evidence = checked.value;
    await deps.crash("after-checks");
    const recorded = await recordChecksFact(deps.db, ref, { kind: "finished", evidence });
    const passed = evidence.checks.filter((c) => c.passed).length;
    deps.log("checks recorded", { job: ref.job, attempt: ref.attempt, sha: ref.sha, recorded, passed, total: evidence.checks.length, error: evidence.error });
    return done({ kind: recorded === "recorded" ? "recorded" : "lost_race", passed, failed: evidence.checks.length - passed, error: evidence.error });
  } finally {
    if (!paused) await terminateNamed(deps, name);
  }
}

async function evidenceOrError(deps: ChecksDeps, ref: ChecksRef, target: ChecksTarget, name: string, run: TaskAttempt): Promise<SliceEnd<ChecksEvidence>> {
  try {
    return await checkCommit(deps, ref, target, name);
  } catch (error) {
    const failure = classify(error);
    if (failure.kind !== "repeatable" && !run.last) throw error;
    deps.log("the checks could not run", { job: ref.job, sha: ref.sha, failure });
    return done({ clean: true, checks: [], error: failure.detail.slice(0, CHECKS_ERROR_MAX) });
  }
}

async function checkCommit(deps: ChecksDeps, ref: ChecksRef, target: ChecksTarget, name: string): Promise<SliceEnd<ChecksEvidence>> {
  if (!target.recipe) throw new Refused("the attempt pinned no recipe, so there are no checks to run");
  const recipe = await loadPinnedRecipe(deps.db, target.recipe);
  const plan = planChecks({ recipe, packageJson: null, files: [] });
  if (plan.checks.length === 0) throw new Refused("the pinned recipe names no checks");
  const sandboxId = await checksSandbox(deps, name, recipe, { repo: target.repo, recipeHash: target.recipe });
  // Setup and the checks may move HEAD, so once setup started the checkout is not made again.
  if (!(await setupLaunched(deps, name, sandboxId))) {
    const checkedOut = await checkoutCommit(deps, sandboxId, { repo: target.repo, jobKey: target.key, key: name, sha: ref.sha });
    if (checkedOut.kind === "blocked") throw new Refused(`the commit could not be fetched: ${checkedOut.outcome}`);
    if (checkedOut.fetched && deps.slice.leftMs() <= 0) return resumeIn(0);
  }
  const setup = await setupWorkspace(deps, { repo: target.repo, key: name }, sandboxId, target.recipe, "checks");
  if (setup.kind === "continue") return setup;
  const { result, ran } = setup.value;
  const saved = await deps.repoSecrets(target.repo);
  const withheld = recipeSecrets(recipe, saved).filter((s) => !s.checks).map((s) => s.name);
  // Every value is redacted, withheld ones too: a setup or check could still print one it found some other way.
  const redact = { envNames: plan.envNames, secrets: saved.map((s) => s.value) };
  const note = withheld.length > 0 ? `\n${withheldFromChecksNote(withheld)}` : "";
  if (!result.ok) return done({ clean: true, error: null, checks: [setupCheck(recipe, result, ran ?? { startedAt: deps.clock(), endedAt: deps.clock() }, redact, note)] });

  const before = await stateBeforeChecks(deps, sandboxId, name);
  const given = givenSecrets(recipe, saved, "checks");
  const checks: EvidenceCheck[] = [];
  for (const step of plan.checks) {
    const files = commandFiles(deps, `${name}.check-${step.name}`);
    const limitSeconds = Math.ceil(CHECK_TIMEOUT_MS / 1_000);
    const place = { files, limitSeconds: limitSeconds + CHECK_GRACE_SECONDS, graceSeconds: CHECK_GRACE_SECONDS };
    let state = await detachedState(deps, sandboxId, place);
    while (state.kind !== "exited") {
      if (state.kind === "idle") {
        const secrets = given.length > 0 ? { file: files.env, names: given.map((s) => s.name) } : null;
        const script = checkScript(step.command, `${deps.workspace.rootInSandbox}/${name}`, { user: deps.workspace.user, secrets, limitSeconds });
        await launchDetached(deps, sandboxId, { ...place, script, env: secrets ? secretsFile(given) : null });
      }
      state = await awaitDetached(deps, sandboxId, place, deps.slice);
      if (state.kind !== "exited" && deps.slice.leftMs() <= 0) return resumeIn(0);
    }
    await deps.crash("after-check");
    const exitCode = CHECK_STOPPED_EXITS.includes(state.exitCode) ? null : state.exitCode;
    const output = await readDetachedLog(deps, sandboxId, files, OUTPUT_KEEP_CHARS);
    checks.push(evidenceCheckOf(step, { ...state, exitCode, output: output + (exitCode === 0 ? "" : note) }, redact));
  }
  const after = await treeState(deps, sandboxId, name);
  return done({ clean: before === after && after.startsWith(`${ref.sha} `), checks, error: null });
}

/** HEAD and a digest of every change in the checkout. */
async function treeState(deps: ChecksDeps, sandboxId: SandboxId, name: string): Promise<string> {
  const state = await checkoutState(deps, sandboxId, name);
  return `${state.split("\n")[0]} ${createHash("sha256").update(state).digest("hex")}`;
}

/** Kept in a root-only file from before the first check, so a later slice compares with the same state. */
async function stateBeforeChecks(deps: ChecksDeps, sandboxId: SandboxId, name: string): Promise<string> {
  const path = `${commandFiles(deps, name).dir}/${name}.before`;
  const kept = (await deps.sandboxes.execOrThrow(sandboxId, `cat '${path}' 2>/dev/null || true`)).trim();
  if (kept) return kept;
  const state = await treeState(deps, sandboxId, name);
  await deps.sandboxes.writeFile(sandboxId, `${path}.tmp`, state);
  await deps.sandboxes.execOrThrow(sandboxId, `mv -f '${path}.tmp' '${path}'`);
  return state;
}

/** A failed setup is the evidence's one check, named custom (Setup on the page), so the head reads as failed, not missing. */
const setupCheck = (recipe: Recipe, setup: Extract<SetupResult, { ok: false }>, ran: NonNullable<SetupEnd["ran"]>, redact: { envNames: readonly string[]; secrets: readonly string[] }, note: string): EvidenceCheck => ({
  ...evidenceCheckOf({ name: "custom", command: recipe.setup.join(" && ") }, { ...ran, exitCode: setup.exitCode, output: `${setup.step}\n${setup.excerpt}${note}` }, redact),
  passed: false,
});

async function checksSandbox(deps: ChecksDeps, name: string, recipe: Recipe, warm: WarmFor): Promise<SandboxId> {
  const [alive] = await deps.sandboxes.listFirstPage({ name, status: ALIVE });
  let sandbox = alive;
  if (!sandbox) {
    const spec = { name, networkPolicy: withHosts(deps.networkPolicy, recipeEgress(recipe)), timeoutSeconds: CHECKS_SANDBOX_TIMEOUT_SECONDS };
    const made = await createSandbox(deps, spec, warm);
    sandbox = made.sandbox;
    deps.log("checks sandbox created", { name, sandboxId: sandbox.id, snapshotId: made.snapshotId });
    await deps.crash("after-create");
  }
  if (sandbox.status === "creating") await deps.sandboxes.waitUntilRunning(sandbox.id);
  return sandbox.id;
}

async function terminateNamed(deps: ChecksDeps, name: string): Promise<void> {
  for (const sandbox of await deps.sandboxes.listFirstPage({ name, status: ALIVE })) {
    await deps.sandboxes.terminate(sandbox.id);
    deps.log("checks sandbox terminated", { name, sandboxId: sandbox.id });
  }
}
