/**
 * Fills the current run with varied state by running checks in order: a disabled repository, jobs that wait on a question,
 * a stopped job, and turns with spend. A check that fails is skipped and named.
 *   seed.ts                         the default checks
 *   seed.ts new-job takeover        only these
 */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { rows } from "./db";
import { needsPipeline, REPO_ROOT, runDir } from "./run";

needsPipeline("seed");
const named = process.argv.slice(2);
const failed: string[] = [];
const checks = named.length > 0 ? named : ["repositories", "new-job", "jobs-list", "takeover", "spend-page"];
for (const check of checks) {
  const { status, stdout, stderr } = spawnSync(process.execPath, ["--import", "tsx", join(REPO_ROOT, `.claude/skills/verify/checks/${check}.ts`)], { cwd: REPO_ROOT, encoding: "utf8" });
  const log = join(runDir(), "logs", `seed-${check}.log`);
  writeFileSync(log, `${stdout}${stderr}`);
  console.log(`seed: ${check} ${status === 0 ? "ok" : `failed, see ${log}`}`);
  if (status !== 0) failed.push(check);
}
console.log(await rows("select stage || ': ' || count(*) from jobs group by stage order by stage"));
if (failed.length === checks.length) process.exitCode = 1;
