/**
 * Starts a disposable factory: its own Neon database, a fake mail service, the built app with its pipeline, and the
 * one-minute timer, with the owner signed in. The pipeline plays a recorded agent session in directories on this machine.
 * VERIFY_SKIP_WEB_BUILD=1 reuses the last build. Use it only when nothing the dashboard imports changed.
 */
import { spawn } from "node:child_process";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createRunDatabase, sweepRunDatabases } from "./databases";
import { bringDown } from "./down";
import { gitState } from "./git-state";
import { OWNER_EMAIL, signInAs } from "./people";
import { alive, CURRENT, pidOf, REPO_ROOT, RUN, runDir, VERIFY_ROOT } from "./run";

const TSX = ["--import", "tsx"];
const NEXT = "node_modules/next/dist/bin/next";
const WEB = join(REPO_ROOT, "apps/web");

if (existsSync(join(CURRENT, "env"))) {
  const pid = pidOf(CURRENT, "web");
  if (pid !== null && alive(pid)) throw new Error(`a run is up already. Drive it, or stop it first with: ${RUN}/scripts/down.ts. One run per checkout: they share apps/web/.next.`);
  await bringDown();
}

async function freePorts(count: number): Promise<number[]> {
  const servers = await Promise.all(Array.from({ length: count }, () => new Promise<ReturnType<typeof createServer>>((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => resolve(server));
  })));
  const ports = servers.map((server) => (server.address() as AddressInfo).port);
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return ports;
}

const id = new Date().toISOString().slice(0, 19).replace(/\D/g, "").replace(/^(\d{8})/, "$1-");
const dir = join(VERIFY_ROOT, "runs", id);
mkdirSync(join(dir, "logs"), { recursive: true });
mkdirSync(join(dir, "evidence"));

const [web, mail, github, identity, linear] = await freePorts(5);
const [swept, database] = await Promise.all([sweepRunDatabases(), createRunDatabase()]);
const baseUrl = `http://localhost:${web}`;
const git = gitState();
const env: Record<string, string> = {
  VERIFY_RUN_ID: id,
  VERIFY_DATABASE: database.name,
  VERIFY_BASE_URL: baseUrl,
  VERIFY_WEB_PORT: String(web),
  VERIFY_GIT_HEAD: git.head,
  VERIFY_GIT_DIRTY: git.dirty,
  DATABASE_URL: database.pooled,
  DATABASE_URL_UNPOOLED: database.direct,
  FACTORY_ENCRYPTION_KEY: `verify-only-key-${id}-padding`,
  BETTER_AUTH_SECRET: `verify-only-auth-secret-${id}`,
  BETTER_AUTH_URL: baseUrl,
  CRON_SECRET: `verify-only-cron-secret-${id}`,
  FACTORY_OWNER_EMAIL: OWNER_EMAIL,
  NYLAS_API_KEY: "verify",
  NYLAS_API_URI: `http://127.0.0.1:${mail}`,
  EMAIL_FROM: "SW FACTORY <codes@factory.example>",
  GITHUB_CLIENT_ID: "verify-client",
  GITHUB_CLIENT_SECRET: "verify-secret",
  FACTORY_DEMO_REPO: "ski043/marshal-factory-demo",
  FACTORY_MAX_RUNNING_JOBS: "3",
  FACTORY_SANDBOX_IMAGE: "verify/factory-agent:1",
  AI_GATEWAY_API_KEY: "verify-unused",
  FACTORY_OPS_SECRET: `verify-only-ops-secret-${id}`,
  // The Workflow SDK keeps its runs in this folder and calls the app on this port.
  WORKFLOW_LOCAL_DATA_DIR: join(dir, "workflow-data"),
  PORT: String(web),
  FACTORY_LOCAL_DEV: "true",
  // Nothing listens on these ports until a check serves a fake there.
  FACTORY_LOCAL_GITHUB_API_URL: `http://127.0.0.1:${github}`,
  FACTORY_LOCAL_IDENTITY_URL: `http://127.0.0.1:${identity}`,
  FACTORY_LOCAL_LINEAR_API_URL: `http://127.0.0.1:${linear}/graphql`,
  FACTORY_LOCAL_SANDBOX_ROOT: join(dir, "sandbox"),
  FACTORY_LOCAL_FIXTURE: process.env.FACTORY_LOCAL_FIXTURE ?? "",
  FACTORY_LOCAL_AGENT_DELAY_MS: process.env.FACTORY_LOCAL_AGENT_DELAY_MS ?? "",
};
// Every other setting is empty, which each reader treats as unset, so no .env file that Next loads can fill it in.
for (const name of ["VERCEL", ...[...readFileSync(join(REPO_ROOT, ".env.example"), "utf8").matchAll(/^([A-Z_]+)=/gm)].map((m) => m[1]!)]) env[name] ??= "";
writeFileSync(join(dir, "env"), `${Object.entries(env).map(([name, value]) => `${name}=${value}`).join("\n")}\n`, { mode: 0o600 });
if (lstatSync(CURRENT, { throwIfNoEntry: false })) rmSync(CURRENT);
symlinkSync(join("runs", id), CURRENT);

/** Only the run's settings: neither this shell nor a .env file reaches the factory. */
const clean = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, ...env } as unknown as NodeJS.ProcessEnv;
const logOf = (name: string) => join(dir, "logs", `${name}.log`);

async function step(name: string, cwd: string, args: string[]): Promise<void> {
  const log = openSync(logOf(name), "a");
  const code = await new Promise((resolve) => spawn(process.execPath, args, { cwd, env: clean, stdio: ["ignore", log, log] }).once("close", resolve));
  closeSync(log);
  if (code !== 0) throw new Error(`${name} failed. See ${logOf(name)}`);
}

/** Starts a server in its own process group, so it outlives this script and down.ts can stop all of it. */
function serve(name: string, cwd: string, args: string[]): void {
  const log = openSync(logOf(name), "a");
  const child = spawn(process.execPath, args, { cwd, env: clean, detached: true, stdio: ["ignore", log, log] });
  closeSync(log);
  if (child.pid === undefined) throw new Error(`${name} did not start`);
  writeFileSync(join(dir, `${name}.pid`), String(child.pid));
  child.unref();
}

const healthy = async () => (await fetch(`${baseUrl}/api/health`).catch(() => null))?.status === 200;

try {
  console.log(`verify: run ${id}, database ${database.name}${swept.length > 0 ? `, dropped ${swept.length} abandoned` : ""}`);
  console.log("verify: migrating, and building the driver and the dashboard");
  const built = await Promise.allSettled([
    step("migrate", REPO_ROOT, [...TSX, "packages/db/src/cli.ts", "migrate"]),
    (async () => {
      await step("build-driver", REPO_ROOT, [...TSX, "packages/driver/scripts/build.ts"]);
      if (process.env.VERIFY_SKIP_WEB_BUILD !== "1") await step("build-web", WEB, [NEXT, "build"]);
    })(),
  ]);
  for (const result of built) if (result.status === "rejected") throw result.reason;
  serve("mail", REPO_ROOT, [...TSX, ".claude/skills/verify/scripts/fake-mail.ts", String(mail), join(dir, "mails.jsonl")]);
  serve("web", WEB, [NEXT, "start", "-H", "localhost", "-p", String(web)]);
  for (const end = Date.now() + 60_000; !(await healthy()); await sleep(250)) {
    if (!alive(pidOf(dir, "web") ?? 0) || Date.now() > end) throw new Error(`the dashboard did not become healthy. See ${logOf("web")}`);
  }
  serve("timer", REPO_ROOT, [...TSX, ".claude/skills/verify/scripts/timer.ts", `${baseUrl}/api/cron/tick`]);
  await signInAs(OWNER_EMAIL, "owner");
  console.log(`verify: up at ${baseUrl}. Evidence goes to ${join(runDir(), "evidence")}`);
} catch (error) {
  console.error(`verify: ${error instanceof Error ? error.message : String(error)}`);
  await bringDown();
  process.exitCode = 1;
}
