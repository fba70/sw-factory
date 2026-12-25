/** Read-only. Answers whether the current run is worth driving. Exits 1 on any failed line. */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { rows } from "./db";
import { gitState } from "./git-state";
import { OWNER_EMAIL } from "./people";
import { alive, pidOf, REPO_ROOT, runDir, runEnv } from "./run";

const dir = runDir();
const env = runEnv(dir);

async function line(what: string, holds: () => boolean | Promise<boolean>): Promise<void> {
  const ok = await Promise.resolve()
    .then(holds)
    .catch(() => false);
  console.log(`${ok ? "ok  " : "FAIL"}  ${what}`);
  if (!ok) process.exitCode = 1;
}

const running = (name: string) => alive(pidOf(dir, name) ?? 0);
const listeners = (port: string) => spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
const groupOf = (pid: string) => Number(spawnSync("ps", ["-o", "pgid=", "-p", pid], { encoding: "utf8" }).stdout);

console.log(`run   ${env.VERIFY_RUN_ID} at ${env.VERIFY_BASE_URL}, database ${env.VERIFY_DATABASE}`);
await line("the dashboard runs and owns its port", () => running("web") && listeners(env.VERIFY_WEB_PORT ?? "").some((pid) => groupOf(pid) === pidOf(dir, "web")));
await line("the fake mail service runs", () => running("mail"));
await line("the one-minute timer runs", () => running("timer"));
await line("/api/health answers with the database ok", async () => ((await (await fetch(`${env.VERIFY_BASE_URL}/api/health`)).json()) as { db?: string }).db === "ok");
await line("the driver bundle is built", () => existsSync(join(REPO_ROOT, "packages/driver/dist/lens.mjs")));
await line("the owner's session is saved", () => existsSync(join(dir, "owner.json")));
await line(`the owner is ${OWNER_EMAIL}`, async () => (await rows("select email from owner_binding")) === OWNER_EMAIL);

const now = gitState();
if (now.head !== env.VERIFY_GIT_HEAD || now.dirty !== env.VERIFY_GIT_DIRTY) console.log("WARN  the working tree changed since the build. Run down.ts, then up.ts, before you trust a result.");
