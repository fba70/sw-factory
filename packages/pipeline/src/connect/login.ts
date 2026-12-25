import { ActorId, done, HARNESSES, isOpenLoginState, lastLineOf, LOGIN_PROVIDER_IDS, LOGIN_SPECS, type Login, type LoginEvent, type LoginProviderId, loginSandboxName, type LoginSpec, type ProvisionHash, resumeIn, type SandboxId, type SliceClock, type SliceEnd, stepLogin, SWEEP } from "@factory/core";
import { approveLogin, type Db, endLogin, getLogin, type LoginRow, markLoginWaiting, recordLoginSandbox, type SealingKeys } from "@factory/db";
import { FACTORY_ROOT } from "@factory/driver/host";
import type { SandboxClient } from "@factory/sandbox";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { type DetachedState, detachedFiles, detachedState, launchDetached, readDetachedLog } from "../detached";
import { createSandbox } from "../snapshot-sandbox";
import { ALIVE } from "../turn/ensure-sandbox";

export const ConnectLoginInput = z.strictObject({ login: z.uuid(), provider: z.enum(LOGIN_PROVIDER_IDS), actor: ActorId });
export type ConnectLoginInput = z.infer<typeof ConnectLoginInput>;

export interface LoginDeps {
  db: Db;
  keys: SealingKeys;
  sandboxes: Pick<SandboxClient, "create" | "getSnapshot" | "waitUntilRunning" | "listFirstPage" | "execOrThrow" | "writeFile" | "readFile" | "terminate" | "get">;
  provisionHash: ProvisionHash;
  slice: SliceClock;
  clock: () => Date;
  pollMs: number;
  /** Set only where the sandbox is this machine. */
  local?: { root: string } & Pick<LoginSpec, "command" | "loginFile">;
  log: (msg: string, fields?: Record<string, unknown>) => void;
}

const OUTPUT_KEPT_BYTES = 16_000;
const LOGIN_SANDBOX_TIMEOUT_SECONDS = SWEEP.loginKeepMs / 1_000;

export type LoginOutcome = Login["state"] | "not_open";

type OpenLogin = Extract<Login, { state: "starting" | "waiting" }>;
const isOpen = (login: Login): login is OpenLogin => isOpenLoginState(login.state);

/**
 * One slice of a sign-in. The CLI runs detached in a sandbox of its own and prints to a file there, and the row holds the
 * link it printed, so the next slice finds the sandbox by its name and goes on watching. The sandbox is terminated once
 * the sign-in is over, never between slices.
 */
export async function connectLogin(deps: LoginDeps, input: ConnectLoginInput): Promise<SliceEnd<LoginOutcome>> {
  const { login: id, provider } = input;
  const row = await getLogin(deps.db, id);
  if (!row || row.provider !== provider) return done("not_open");
  const name = loginSandboxName(provider, id);
  const [alive] = await deps.sandboxes.listFirstPage({ name, status: ALIVE });
  let sandboxId = alive?.id ?? null;
  let paused = false;
  try {
    if (!isOpenLoginState(row.state)) return done(alive ? row.state : "not_open");
    if (!alive && row.sandboxId) {
      await endLogin(deps.db, id, "failed", "The sign-in's sandbox ended early. Start it again.");
      return done("failed");
    }
    if (!sandboxId) {
      const { sandbox } = await createSandbox(deps, { name, networkPolicy: { type: "allow-list", hosts: HARNESSES[provider].loginEgress }, timeoutSeconds: LOGIN_SANDBOX_TIMEOUT_SECONDS });
      sandboxId = sandbox.id;
      deps.log("login sandbox created", { login: id, provider, sandboxId });
    }
    if (row.sandboxId !== sandboxId && !(await recordLoginSandbox(deps.db, id, sandboxId))) return done("cancelled");
    await deps.sandboxes.waitUntilRunning(sandboxId);
    const login = await holdLogin(deps, input, row, sandboxId);
    if (login === "slice_over") {
      paused = true;
      return resumeIn(0);
    }
    deps.log("login ended", { login: id, provider, state: login.state });
    return done(login.state);
  } catch (error) {
    await endLogin(deps.db, id, "failed", "The sign-in stopped on an error. Start it again.");
    throw error;
  } finally {
    if (sandboxId && !paused) await deps.sandboxes.terminate(sandboxId);
  }
}

type At = { id: string; provider: LoginProviderId; actor: ActorId; sandboxId: SandboxId };

const specOf = (deps: LoginDeps, provider: LoginProviderId) => ({ ...LOGIN_SPECS[provider], ...deps.local });

const resumed = (row: LoginRow, now: Date): OpenLogin =>
  row.state === "waiting" && row.url && row.expiresAt ? { state: "waiting", url: row.url, userCode: row.userCode, expiresAt: row.expiresAt } : { state: "starting", startedAt: now };

async function holdLogin(deps: LoginDeps, { login: id, provider, actor }: ConnectLoginInput, row: LoginRow, sandboxId: SandboxId): Promise<Login | "slice_over"> {
  const at: At = { id, provider, actor, sandboxId };
  const files = detachedFiles(`${deps.local?.root ?? FACTORY_ROOT}/setup`, "login");
  const place = { files, limitSeconds: LOGIN_SANDBOX_TIMEOUT_SECONDS - 60, graceSeconds: 60 };
  let login: OpenLogin = resumed(row, deps.clock());
  for (let first = true; ; first = false) {
    const seen = await look(deps, sandboxId, () => detachedState(deps, sandboxId, place));
    if (seen.kind === "down") return settle(deps, at, login, { kind: "crashed", error: `The sign-in's sandbox ended (${String(seen.error)}). Start it again.` }, null);
    const state = seen.kind === "seen" ? seen.value : null;
    if (state?.kind === "idle") {
      if (state.launches > 0) return lost(deps, at, login);
      await launchDetached(deps, sandboxId, { ...place, script: specOf(deps, provider).command, env: null });
    }
    if (login.state === "starting") {
      if (first && state?.kind === "running") login = { state: "starting", startedAt: new Date(deps.clock().getTime() - state.seconds * 1_000) };
      const printed = await look(deps, sandboxId, () => deps.sandboxes.execOrThrow(sandboxId, `head -c ${OUTPUT_KEPT_BYTES} '${files.log}' 2>/dev/null || true`));
      const prompted = printed.kind === "seen" ? stepLogin(provider, login, { kind: "output", text: printed.value, at: deps.clock() }) : login;
      if (prompted.state === "waiting") {
        if (!(await markLoginWaiting(deps.db, id, prompted))) return { state: "cancelled" };
        deps.log("login waiting", { login: id, provider, expiresAt: prompted.expiresAt.toISOString() });
        login = prompted;
      }
    }
    if (state?.kind === "exited") return finish(deps, at, login, state, await readDetachedLog(deps, sandboxId, files, OUTPUT_KEPT_BYTES));
    const next: Login = stepLogin(provider, login, (await getLogin(deps.db, id))?.state === "cancelled" ? { kind: "cancelled" } : { kind: "tick", at: deps.clock() });
    if (!isOpen(next)) return recordEnd(deps, id, next);
    login = next;
    if (deps.slice.leftMs() <= 0) return "slice_over";
    await sleep(Math.min(deps.pollMs, deps.slice.leftMs()));
  }
}

/** A failed look says nothing about the sign-in while the platform still reports the sandbox up. */
async function look<T>(deps: LoginDeps, sandboxId: SandboxId, read: () => Promise<T>): Promise<{ kind: "seen"; value: T } | { kind: "unseen" } | { kind: "down"; error: unknown }> {
  try {
    return { kind: "seen", value: await read() };
  } catch (error) {
    if (!(await sandboxStillUp(deps, sandboxId))) return { kind: "down", error };
    deps.log("could not look at the sign-in; looking again", { sandboxId, error: String(error) });
    return { kind: "unseen" };
  }
}

async function finish(deps: LoginDeps, at: At, login: OpenLogin, ended: Extract<DetachedState, { kind: "exited" }>, output: string): Promise<Login> {
  const loginFile = ended.exitCode === 0 ? await readLoginFile(deps, at) : null;
  return settle(deps, at, login, { kind: "exit", code: ended.exitCode, loginFile, lastLine: lastLineOf(output), at: deps.clock() }, loginFile);
}

/** The process that would have written the exit code is gone, so only the login file can say that the sign-in worked. */
async function lost(deps: LoginDeps, at: At, login: OpenLogin): Promise<Login> {
  const loginFile = await readLoginFile(deps, at);
  if (loginFile) return settle(deps, at, login, { kind: "exit", code: 0, loginFile, lastLine: "", at: deps.clock() }, loginFile);
  return settle(deps, at, login, { kind: "crashed", error: "The sign-in ended without a result. Start it again." }, null);
}

async function settle(deps: LoginDeps, at: At, login: OpenLogin, event: LoginEvent, loginFile: string | null): Promise<Login> {
  const next = stepLogin(at.provider, login, event);
  if (next.state === "approved" && loginFile) {
    const saved = await approveLogin(deps.db, deps.keys, at.id, loginFile, at.actor, deps.clock());
    return saved ? next : { state: "cancelled" };
  }
  return recordEnd(deps, at.id, next);
}

async function recordEnd(deps: LoginDeps, id: string, login: Login): Promise<Login> {
  if (login.state === "failed" || login.state === "expired") await endLogin(deps.db, id, login.state, login.error);
  return login;
}

const SANDBOX_DOWN = new Set(["terminated", "errored", "suspended"]);

async function sandboxStillUp(deps: LoginDeps, sandboxId: SandboxId): Promise<boolean> {
  try {
    return !SANDBOX_DOWN.has((await deps.sandboxes.get(sandboxId)).status);
  } catch (error) {
    return (error as { statusCode?: number }).statusCode !== 404;
  }
}

async function readLoginFile(deps: LoginDeps, { sandboxId, provider }: At): Promise<string | null> {
  try {
    const text = new TextDecoder().decode(await deps.sandboxes.readFile(sandboxId, specOf(deps, provider).loginFile)).trim();
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}
