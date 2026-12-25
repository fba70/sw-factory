import {
  buildScript,
  ENV_NAME,
  buildStepOf,
  done,
  missingEnv,
  missingSecretsStep,
  type Recipe,
  type RecipeHash,
  type RepoFullName,
  redactSecrets,
  resumeIn,
  SECRET_MIN_LENGTH,
  type SandboxId,
  type SliceEnd,
  SETUP_EXCERPT_MAX,
  secretsFile,
  setupExcerpt,
  setupSecretNames,
} from "@factory/core";
import { loadPinnedRecipe, type RepoSecret, type SetupResult } from "@factory/db";
import { FACTORY_ROOT } from "@factory/driver/host";
import { type DetachedFiles, detachedFiles, detachedState, awaitDetached, type Exited, launchDetached, readDetachedLog } from "../detached";
import { ownDir } from "../own-dir";
import type { TurnDeps } from "./deps";

const q = (arg: string) => `'${arg.replaceAll("'", `'\\''`)}'`;

/** How long past its time limit setup may go without an exit code before the attempt fails and leaves the rest to a retry. */
const SETUP_GRACE_SECONDS = 2 * 60;
const LOG_TAIL_BYTES = 64 * 1024;
/** Leaves a build that scans at the start of a slice the time to take its snapshot in the same one. */
const SCAN_TIMEOUT_MS = 5 * 60_000;
const LEAKS_SHOWN = 10;
/** Enough to name every secret in a file; a value copied all over one file is one leak, not a reason to scan for minutes. */
const MATCHED_LINES_PER_FILE = 100;

const setupDir = (deps: Pick<TurnDeps, "driver">) => `${deps.driver.root ?? FACTORY_ROOT}/setup`;

/** The files of one detached command of a sandbox, by its key. */
export const commandFiles = (deps: Pick<TurnDeps, "driver">, key: string): DetachedFiles => detachedFiles(setupDir(deps), key);

/**
 * Root-only, like the clone's private directory: the env and scan files hold secret values, and the agent could plant
 * links in a directory it can write. Every name is fixed per job, so a retried run overwrites the same files instead of
 * leaving a second copy.
 */
export const setupFiles = (deps: Pick<TurnDeps, "driver">, key: string) => ({ ...commandFiles(deps, key), scan: `${setupDir(deps)}/${key}.scan`, given: `${setupDir(deps)}/${key}.given` });

type Files = ReturnType<typeof setupFiles>;

/**
 * Prints `file<TAB><n><TAB><path>` or `process<TAB><n><TAB><pid>` for each place that holds the n-th value of the scan
 * file: anything the agent can read once its turn starts. That is its checkout, its home, the shared temp directories, and
 * the environment of any process of its user that setup left running. Values reach grep as a pattern file, never argv,
 * which any user can read in /proc, and the matches stay in this script. With no agent user (local runs) the agent reads
 * whatever the factory can, so only the checkout is scanned: the host's own /tmp would prove nothing and take minutes.
 */
function scanScript(f: Files, checkout: string, user: string | null): string {
  const places = [q(checkout), ...(user ? ['"$home"', "/tmp", "/var/tmp", "/dev/shm"] : [])];
  return [
    "set -u",
    `patterns=${q(f.scan)}`,
    `trap 'rm -f "$patterns"' EXIT`,
    `home=${user ? `$(getent passwd ${q(user)} | cut -d: -f6)` : ""}`,
    "set --",
    `for d in ${places.join(" ")}; do [ -n "$d" ] && [ -d "$d/" ] && set -- "$@" "$d/"; done`,
    `nth() { n=0; while IFS= read -r v; do n=$((n+1)); [ "$v" = "$1" ] && echo "$n"; done < "$patterns"; }`,
    `if [ $# -gt 0 ]; then`,
    `  grep -raoF -m ${MATCHED_LINES_PER_FILE} -D skip --null -f "$patterns" -- "$@" 2>/dev/null | while IFS= read -r -d '' path && IFS= read -r m; do`,
    `    for n in $(nth "$m"); do printf 'file\\t%s\\t%s\\n' "$n" "$path"; done`,
    "  done",
    "fi",
    ...(user
      ? [
          `uid=$(id -u ${q(user)})`,
          `for p in /proc/[0-9]*; do`,
          `  [ "$(stat -c %u "$p" 2>/dev/null)" = "$uid" ] || continue`,
          `  tr '\\0' '\\n' < "$p/environ" 2>/dev/null | grep -aoF -f "$patterns" 2>/dev/null | while IFS= read -r m; do`,
          `    for n in $(nth "$m"); do printf 'process\\t%s\\t%s\\n' "$n" "\${p#/proc/}"; done`,
          "  done",
          "done",
        ]
      : []),
    "exit 0",
  ].join("\n");
}

async function leftBehind(deps: SetupDeps, sandboxId: SandboxId, f: Files, checkout: string, secrets: readonly RepoSecret[]): Promise<SetupResult | null> {
  const scanned = secrets.filter((s) => s.value.length >= SECRET_MIN_LENGTH);
  if (scanned.length === 0) return null;
  await deps.sandboxes.writeFile(sandboxId, f.scan, scanned.map((s) => `${s.value}\n`).join(""));
  const scan = await deps.sandboxes.exec(sandboxId, `bash -c ${q(scanScript(f, checkout, deps.workspace.user))}`, { timeoutMs: SCAN_TIMEOUT_MS });
  if (scan.exitCode !== 0) throw new Error(`the scan for setup's secrets exited ${scan.exitCode}`);
  const hits = scan.stdout
    .split("\n")
    .map((line) => line.split("\t"))
    .flatMap(([kind, n, where]) => {
      const secret = scanned[Number(n) - 1];
      return secret && where && (kind === "file" || kind === "process") ? [{ kind, name: secret.name, where: where.replace(/\/{2,}/g, "/") }] : [];
    });
  if (hits.length === 0) return null;
  const names = (kind: "file" | "process") => [...new Set(hits.filter((h) => h.kind === kind).map((h) => h.name))];
  const onDisk = names("file");
  const step = onDisk.length > 0 ? `setup left ${onDisk.join(", ")} on disk` : `setup left ${names("process").join(", ")} in a running process`;
  const lines = [...new Set(hits.map((h) => `${h.name}: ${h.kind === "file" ? h.where : `process ${h.where}`}`))];
  const excerpt = redactSecrets([...lines.slice(0, LEAKS_SHOWN), ...(lines.length > LEAKS_SHOWN ? [`and ${lines.length - LEAKS_SHOWN} more`] : [])].join("\n"), secrets.map((s) => s.value));
  return { ok: false, exitCode: null, step: step.length <= 200 ? step : `${step.slice(0, 199)}…`, excerpt: excerpt.slice(0, SETUP_EXCERPT_MAX) };
}

/**
 * The sandbox's record of every secret name a launch handed over. It lives in the sandbox, as any leftover does: a retry
 * that reuses the sandbox finds the names an earlier launch gave, even after the owner took one back from checks, and a
 * fresh sandbox, which holds no leftover, starts empty. Names are env names, so they are safe in the command; appending
 * is atomic, so two runs at once lose neither's names. A name is recorded before its launch, so a crash in between can
 * only widen the scan.
 */
async function recordGiven(deps: SetupDeps, sandboxId: SandboxId, f: Files, names: readonly string[]): Promise<void> {
  if (names.length === 0) return;
  await deps.sandboxes.execOrThrow(sandboxId, ["set -e", `printf '%s\\n' ${names.join(" ")} >> ${q(f.given)}`, `chmod 600 ${q(f.given)}`].join("\n"));
}

/** Read once setup has exited, so it holds what a concurrent or zombie run recorded while setup ran. */
async function readGiven(deps: SetupDeps, sandboxId: SandboxId, f: Files): Promise<string[]> {
  const union = await deps.sandboxes.execOrThrow(sandboxId, `sort -u ${q(f.given)} 2>/dev/null || true`);
  return union.split("\n").filter((name) => ENV_NAME.test(name));
}

/**
 * Every secret any launch in this sandbox was given, not only this one's, since a retry reuses the sandbox. The secrets
 * are read again too, so a name a concurrent run gave from a secret saved after this run read them has its value.
 */
async function givenInSandbox(deps: SetupDeps, sandboxId: SandboxId, f: Files, repo: RepoFullName, saved: readonly RepoSecret[]): Promise<RepoSecret[]> {
  const names = await readGiven(deps, sandboxId, f);
  const values = new Map([...saved, ...(await deps.repoSecrets(repo))].map((s) => [`${s.name}\0${s.value}`, s]));
  return [...values.values()].filter((s) => names.includes(s.name));
}

function missingSecrets(recipe: Recipe, saved: readonly RepoSecret[]): SetupResult | null {
  const missing = missingEnv(recipe, saved.map((s) => s.name));
  if (missing.length === 0) return null;
  const excerpt = `Save ${missing.join(", ")} under Secrets on /repos, then retry the job. Setup did not run.`;
  return { ok: false, exitCode: null, step: missingSecretsStep(missing), excerpt: excerpt.slice(0, SETUP_EXCERPT_MAX) };
}

/** The saved secrets the recipe's commands could get (core `setupSecretNames`). */
export function recipeSecrets(recipe: Recipe, saved: readonly RepoSecret[]): RepoSecret[] {
  const names = setupSecretNames(recipe, saved.map((s) => s.name));
  return saved.filter((s) => names.includes(s.name));
}

/**
 * Who runs the setup: a turn's setup runs before the agent starts, on code the agent has not touched; a checks run sets up
 * the agent's commit, whose install scripts and checks are the agent's code. So checks get only the secrets the owner let
 * them read.
 */
export type SetupScope = "turn" | "checks";

export const givenSecrets = (recipe: Recipe, saved: readonly RepoSecret[], scope: SetupScope): RepoSecret[] => recipeSecrets(recipe, saved).filter((s) => scope === "turn" || s.checks);

/** What setup needs from a run: a turn's run, or a runChecks run in a sandbox of its own. */
export type SetupDeps = Pick<TurnDeps, "db" | "sandboxes" | "driver" | "workspace" | "repoSecrets" | "timings" | "clock" | "slice"> & { crash: (point: "after-setup-launch") => void | Promise<void> };

/** The checkout is `<workspace root>/<key>`, and the key names setup's files, so each checkout's setup runs once. */
export interface SetupTarget {
  repo: RepoFullName;
  key: string;
}

/** `ran` is null when setup never started. */
export interface SetupEnd {
  result: SetupResult;
  ran: Pick<Exited, "startedAt" | "endedAt"> | null;
}

/** Whether this sandbox ever launched the setup, so its checkout may no longer be as it was made. */
export const setupLaunched = async (deps: Pick<SetupDeps, "sandboxes" | "driver" | "timings">, key: string, sandboxId: SandboxId): Promise<boolean> =>
  (await deps.sandboxes.exec(sandboxId, `test -e ${q(setupFiles(deps, key).launched)}`)).exitCode === 0;

/**
 * The pinned recipe's setup, detached from this run: a later slice, a retried task or a zombie run waits for the same exit
 * code, and a crash between the exec and the fact converges on the code the first launch wrote. The secrets the scope is
 * given reach the setup commands through a root-only file the script sources and removes; then the value of every secret
 * any launch in this sandbox was given (`recordGiven`) is looked for wherever the agent could read it.
 */
export async function setupWorkspace(deps: SetupDeps, target: SetupTarget, sandboxId: SandboxId, pinned: RecipeHash, scope: SetupScope = "turn"): Promise<SliceEnd<SetupEnd>> {
  const recipe = await loadPinnedRecipe(deps.db, pinned);
  const saved = await deps.repoSecrets(target.repo);
  const files = setupFiles(deps, target.key);
  const checkout = `${deps.workspace.rootInSandbox}/${target.key}`;
  const place = { files, limitSeconds: Math.ceil(deps.timings.setupMs / 1_000), graceSeconds: SETUP_GRACE_SECONDS };
  const { slice } = deps;
  let state = await detachedState(deps, sandboxId, place);
  let waited = false;
  while (state.kind !== "exited") {
    if (state.kind === "idle") {
      const missing = missingSecrets(recipe, saved);
      if (missing) return done({ result: missing, ran: null });
      const secrets = givenSecrets(recipe, saved, scope);
      const names = secrets.map((s) => s.name);
      await deps.sandboxes.execOrThrow(sandboxId, ["set -e", ...ownDir(files.dir, "0700")].join("\n"));
      await recordGiven(deps, sandboxId, files, names);
      const script = buildScript(recipe, checkout, { checks: false, user: deps.workspace.user, secrets: secrets.length > 0 ? { file: files.env, names } : null });
      await launchDetached(deps, sandboxId, { ...place, script, env: secrets.length > 0 ? secretsFile(secrets) : null });
      await deps.crash("after-setup-launch");
    }
    state = await awaitDetached(deps, sandboxId, place, slice);
    waited = true;
    if (state.kind !== "exited" && slice.leftMs() <= 0) return resumeIn(0);
  }
  // The scan may take minutes, so a slice that spent its time waiting leaves it to the next one.
  if (waited && slice.leftMs() <= 0) return resumeIn(0);
  const ran = { startedAt: state.startedAt, endedAt: state.endedAt };
  if (state.exitCode === 0) return done({ result: (await leftBehind(deps, sandboxId, files, checkout, await givenInSandbox(deps, sandboxId, files, target.repo, saved))) ?? { ok: true }, ran });
  const log = await readDetachedLog(deps, sandboxId, files, LOG_TAIL_BYTES);
  const values = (await givenInSandbox(deps, sandboxId, files, target.repo, saved)).map((s) => s.value);
  return done({ result: { ok: false, exitCode: state.exitCode, step: buildStepOf(state.exitCode), excerpt: setupExcerpt(log, recipe, [...values, ...givenSecrets(recipe, saved, scope).map((s) => s.value)]) }, ran });
}
