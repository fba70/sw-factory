import type { SandboxId, SliceClock } from "@factory/core";
import type { SandboxClient } from "@factory/sandbox";
import { randomBytes } from "node:crypto";
import { ownDir } from "./own-dir";

const q = (arg: string) => `'${arg.replaceAll("'", `'\\''`)}'`;

const KILL_GRACE_SECONDS = 10;
const POLL_SECONDS = 0.2;
const TICK_MS = 60_000;
/** How long a launched runner may take to reach its lock before it counts as dead. */
const RUNNER_START_SECONDS = 10;
const LAUNCHES_MAX = 5;

/** Root-only: the log holds whatever the command printed, and the env file holds secret values. */
export function detachedFiles(dir: string, key: string) {
  const at = `${dir}/${key}`;
  return { dir, script: `${at}.sh`, log: `${at}.log`, code: `${at}.code`, lock: `${at}.lock`, env: `${at}.env`, launched: `${at}.launched` };
}

export type DetachedFiles = ReturnType<typeof detachedFiles>;

export interface DetachedDeps {
  sandboxes: Pick<SandboxClient, "execOrThrow" | "writeFile">;
}

export interface DetachedPlace {
  files: DetachedFiles;
  limitSeconds: number;
  /** How long past its limit the command may go without an exit code. */
  graceSeconds: number;
}

export interface DetachedCommand extends DetachedPlace {
  script: string;
  /** What the script sources from `files.env` and removes. */
  env: string | null;
}

export interface Exited {
  kind: "exited";
  exitCode: number;
  startedAt: Date;
  endedAt: Date;
}
/** `idle` with launches: it was started, and what ran it died without an exit code, as when the sandbox stopped. */
export type DetachedState = { kind: "idle"; launches: number } | { kind: "running"; seconds: number } | Exited;

/**
 * Runs the script once per sandbox, however many runs launch it: the first runner to take the lock runs it and writes the
 * exit code, and any other finds the code and exits. The code arrives by rename, so a code file is always whole. The
 * script gets no lock descriptor, so a daemon it leaves running cannot hold the lock. The script reads and removes the
 * env file first thing; every runner removes it again on exit, so no path leaves it behind.
 */
function runner(f: DetachedFiles, limitSeconds: number): string {
  return [
    `env_file=${q(f.env)}`,
    `trap 'rm -f "$env_file"' EXIT`,
    `now_ms() { t=$(date +%s%3N); case "$t" in *N) t=$(date +%s)000;; esac; echo "$t"; }`,
    `[ -e ${q(f.code)} ] && exit 0`,
    `exec 9>${q(f.lock)}`,
    "flock 9",
    `[ -e ${q(f.code)} ] && exit 0`,
    "began=$(now_ms)",
    `9>&- timeout -k ${KILL_GRACE_SECONDS} ${limitSeconds} bash ${q(f.script)} >${q(f.log)} 2>&1 </dev/null`,
    "st=$?",
    `echo "$st $began $(now_ms)" >${q(`${f.code}.tmp`)} && mv -f ${q(`${f.code}.tmp`)} ${q(f.code)}`,
  ].join("\n");
}

/**
 * One look at the command, waiting up to `ticks` polls for its exit. A lock nobody holds with no exit code means its
 * runner died, as when the sandbox stopped, unless it was launched a moment ago. Once the code exists no script will read
 * the env file, so a copy a second launch wrote meanwhile goes too.
 */
const look = (f: DetachedFiles, ticks: number) =>
  [
    `code=${q(f.code)}`,
    `for ((i = 0; i < ${ticks}; i++)); do [ -e "$code" ] && break; sleep ${POLL_SECONDS}; done`,
    `launches=$(cat ${q(f.launched)} 2>/dev/null | wc -l | tr -d ' ')`,
    `age=$(( $(date +%s) - $(tail -n 1 ${q(f.launched)} 2>/dev/null || echo 0) + 0 ))`,
    `free=; if [ "$launches" -gt 0 ] && [ "$age" -ge ${RUNNER_START_SECONDS} ] && ( exec 9<>${q(f.lock)}; flock -n 9 ); then free=1; fi`,
    `if [ -e "$code" ]; then rm -f ${q(f.env)}; echo "exited $(cat "$code")"; elif [ "$launches" -eq 0 ] || [ -n "$free" ]; then echo "idle $launches"; else echo "running $age"; fi`,
  ].join("\n");

async function lookAt(deps: DetachedDeps, sandboxId: SandboxId, at: DetachedPlace, ticks: number): Promise<DetachedState> {
  const answer = (await deps.sandboxes.execOrThrow(sandboxId, look(at.files, ticks))).trim().split("\n").at(-1) ?? "";
  const [state, ...rest] = answer.split(" ");
  const [first = Number.NaN, began = Number.NaN, ended = Number.NaN] = rest.map(Number);
  if (state === "exited" && [first, began, ended].every(Number.isInteger)) return { kind: "exited", exitCode: first, startedAt: new Date(began), endedAt: new Date(ended) };
  if (state === "idle") {
    if (first >= LAUNCHES_MAX) throw new Error(`the command was launched ${first} times and never reached its end`);
    return { kind: "idle", launches: first };
  }
  if (state === "running") {
    if (first > at.limitSeconds + at.graceSeconds) throw new Error(`the command wrote no exit code within ${Math.round((at.limitSeconds + at.graceSeconds) / 60)} minutes`);
    return { kind: "running", seconds: first };
  }
  throw new Error(`the command's exit code file holds ${JSON.stringify(answer.slice(0, 100))}`);
}

export const detachedState = (deps: DetachedDeps, sandboxId: SandboxId, at: DetachedPlace): Promise<DetachedState> => lookAt(deps, sandboxId, at, 0);

/** Starts the command unless it ever ended here; a launch beside a running one only waits for its lock. */
export async function launchDetached(deps: DetachedDeps, sandboxId: SandboxId, { files: f, script, env, limitSeconds }: DetachedCommand): Promise<void> {
  await deps.sandboxes.execOrThrow(sandboxId, ["set -e", ...ownDir(f.dir, "0700")].join("\n"));
  const draft = `${f.script}.${randomBytes(6).toString("hex")}`;
  await deps.sandboxes.writeFile(sandboxId, draft, script);
  if (env !== null) await deps.sandboxes.writeFile(sandboxId, f.env, env);
  await deps.sandboxes.execOrThrow(
    sandboxId,
    [
      "set -e",
      ...ownDir(f.dir, "0700"),
      `chmod 600 ${q(f.env)} 2>/dev/null || true`,
      `mv -f ${q(draft)} ${q(f.script)}`,
      `if [ ! -e ${q(f.code)} ]; then date +%s >> ${q(f.launched)}; setsid bash -c ${q(runner(f, limitSeconds))} </dev/null >/dev/null 2>&1 & else rm -f ${q(f.env)}; fi`,
    ].join("\n"),
  );
}

/** Waits for a launched command until it ends or the slice does. It looks at least once, so a slice always gets somewhere. */
export async function awaitDetached(deps: DetachedDeps, sandboxId: SandboxId, at: DetachedPlace, slice: SliceClock): Promise<DetachedState> {
  for (;;) {
    const ticks = Math.max(1, Math.floor(Math.min(TICK_MS, slice.leftMs()) / (POLL_SECONDS * 1_000)));
    const state = await lookAt(deps, sandboxId, at, ticks);
    if (state.kind !== "running" || slice.leftMs() <= 0) return state;
  }
}

/** The end of the log. A tail cut mid-line could start with the end of a secret, which no exact match would catch, so that line is dropped. */
export const readDetachedLog = (deps: DetachedDeps, sandboxId: SandboxId, f: DetachedFiles, bytes: number): Promise<string> =>
  deps.sandboxes.execOrThrow(
    sandboxId,
    `if [ "$(wc -c < ${q(f.log)} 2>/dev/null || echo 0)" -gt ${bytes} ]; then tail -c ${bytes} ${q(f.log)} | tail -n +2; else cat ${q(f.log)} 2>/dev/null; fi; true`,
  );
