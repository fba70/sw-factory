/** Stops what up.ts started for the current run and drops its database. Keeps the evidence, the mails and the logs. */
import { lstatSync, readlinkSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { dropRunDatabase } from "./databases";
import { alive, CURRENT, pidOf, runDir, runEnv } from "./run";

async function stop(dir: string, name: string): Promise<void> {
  const pid = pidOf(dir, name);
  if (pid !== null && alive(pid)) {
    process.kill(-pid, "SIGTERM");
    for (let i = 0; i < 50 && alive(pid); i++) await sleep(100);
    if (alive(pid)) process.kill(-pid, "SIGKILL");
    console.log(`verify: stopped ${name}`);
  }
  rmSync(join(dir, `${name}.pid`), { force: true });
}

export async function bringDown(): Promise<void> {
  const dir = runDir();
  const env = runEnv(dir);
  await Promise.all([stop(dir, "timer"), stop(dir, "web"), stop(dir, "mail")]);
  await dropRunDatabase(env.VERIFY_DATABASE ?? "");
  console.log(`verify: dropped ${env.VERIFY_DATABASE}`);
  rmSync(env.FACTORY_LOCAL_SANDBOX_ROOT || join(dir, "sandbox"), { recursive: true, force: true });
  rmSync(join(dir, "workflow-data"), { recursive: true, force: true });
  // The settings hold a database password and the states hold sessions, so they go last: until the drop they are the only way back.
  for (const file of ["owner.json", "hubot.json", "env"]) rmSync(join(dir, file), { force: true });
  if (lstatSync(CURRENT, { throwIfNoEntry: false }) && basename(readlinkSync(CURRENT)) === basename(dir)) rmSync(CURRENT);
  console.log(`verify: evidence kept in ${join(dir, "evidence")}`);
}

if (import.meta.main) await bringDown();
