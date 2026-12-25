import { parseRecipe, RECIPE_PATH } from "@factory/core";
import { createDatabase, recipeHashOf } from "@factory/db";
import { agentImage } from "../../../../packages/sandbox/src";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Locator, Page } from "playwright";
import { rows } from "../scripts/db";
import { openDashboard, reposPath } from "../scripts/drive";
import { serveFakeGitHub } from "../scripts/fake-github";
import { runDir, runEnv } from "../scripts/run";

/** db.ts reads only, so the seeded rows go through a connection of the check's own. */
const database = createDatabase(runEnv().DATABASE_URL_UNPOOLED ?? "", 1);
const repo = `acme/warm-${randomUUID().slice(0, 6)}`;
const recipeText = JSON.stringify({ setup: ["true"], checks: {} });
const parsed = parseRecipe(recipeText);
if (!parsed.ok) throw new Error(`the check's recipe must parse: ${parsed.error}`);
const hash = recipeHashOf(parsed.recipe);
const key = (c: string) => c.repeat(64);

const sql = async (query: string) => void (await database.pool.query(query));
const check = (ok: boolean, message: string) => {
  if (!ok) throw new Error(message);
};

async function reloadUntil(page: Page, region: Locator, text: string, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await page.goto(reposPath(repo));
    if (await region.getByText(text).isVisible()) return;
    if (Date.now() > deadline) throw new Error(`${repo} never showed ${JSON.stringify(text)}; it reads ${JSON.stringify(await region.textContent())}`);
    await sleep(1_000);
  }
}

const currentImage = agentImage(runEnv()).hash;
const olderImage = "b".repeat(64);

/** The local factory takes no snapshots, so each state is a row written the way buildWarmSnapshot writes it. */
const insert = (id: string, status: string, extra: string, provisionHash: string) =>
  sql(
    `insert into warm_snapshots (id, repo, warm_key, recipe_hash, provision_hash, main_sha, status, ${extra.split("|")[0]}) values ('${id}', '${repo}', '${key(id.at(-1) ?? "0")}', '${hash}', '${provisionHash}', '${"c".repeat(40)}', '${status}', ${extra.split("|")[1]})`,
  );

const served = await serveFakeGitHub({ [repo]: { installation: 7, files: { "README.md": "warm check\n", "bun.lock": "lock\n", [RECIPE_PATH]: recipeText } } });
const dashboard = await openDashboard("warm-snapshot");
const { page, note, capture } = dashboard;
try {
  await page.goto(reposPath(repo));
  await page.getByRole("button", { name: `Add ${repo}` }).click();
  await page.getByRole("status").getByText(`${repo} added.`).waitFor();
  const row = page.getByRole("list", { name: "Registered repositories" }).getByRole("listitem", { name: repo });
  const warm = row.getByRole("region", { name: `Warm snapshot of ${repo}` });
  await reloadUntil(page, row, `Recipe ${hash.slice(0, 12)}.`);
  const files = await rows(`select coalesce(warm_files, '-') from repo_recipes where repo = '${repo}'`);
  check(/^[0-9a-f]{64}$/.test(files), `syncRepo recorded warm_files ${files}`);
  await warm.getByText("No warm snapshot yet. Jobs start from the agent image.").waitFor();
  check((await warm.getAttribute("data-warm-snapshot")) === "none", "the warm section is not in state none");
  await capture("01-none", `section[aria-label="Warm snapshot of ${repo}"]`);
  await capture("01-none-page", "main");
  note({ step: "recipe read, no warm snapshot", warmFiles: files });

  const ready = `warm_${randomUUID().slice(0, -1)}a`;
  await insert(ready, "ready", `snapshot_id, finished_at|'snp-warmready', now()`, currentImage);
  await reloadUntil(page, warm, `Ready: key ${key("a").slice(0, 12)}`);
  await warm.getByText(`at main ${"c".repeat(7)}.`).waitFor();
  check((await warm.getAttribute("data-warm-snapshot")) === "ready", "the warm section is not ready");
  await capture("02-ready", `section[aria-label="Warm snapshot of ${repo}"]`);
  note({ step: "ready row shows its key, time and main sha" });

  const building = `warm_${randomUUID().slice(0, -1)}b`;
  await insert(building, "building", `lease_owner, heartbeat_at, started_at|'trn-check', now(), now() + interval '1 second'`, currentImage);
  await reloadUntil(page, warm, "Building since");
  await warm.getByText(`Ready: key ${key("a").slice(0, 12)}`).waitFor();
  check((await warm.getAttribute("data-warm-snapshot")) === "building", "the warm section is not building");
  await capture("03-building", `section[aria-label="Warm snapshot of ${repo}"]`);
  note({ step: "a build in progress shows its start and the ready snapshot jobs still use" });

  const error = "setup needs the required secrets NPM_TOKEN, and a warm snapshot is built without secrets so that none is ever in an image. Jobs in this repo start from the agent image.";
  await sql(`update warm_snapshots set status = 'failed', error = '${error}', finished_at = now(), lease_owner = null where id = '${building}'`);
  await sql(`update warm_snapshots set status = 'gone', retired_at = now() where id = '${ready}'`);
  await reloadUntil(page, warm, "Last build failed");
  await warm.getByText("Jobs start from the agent image.").waitFor();
  await warm.getByText(error).waitFor();
  check((await warm.getAttribute("data-warm-snapshot")) === "failed", "the warm section is not failed");
  await capture("04-failed", `section[aria-label="Warm snapshot of ${repo}"]`);
  note({ step: "a failed build shows its error, and with no ready row jobs use the agent image" });

  const stale = `warm_${randomUUID().slice(0, -1)}d`;
  await insert(stale, "ready", `snapshot_id, finished_at, started_at|'snp-warmstale', now(), now() + interval '1 minute'`, olderImage);
  await reloadUntil(page, warm, `Key ${key("d").slice(0, 12)} was built on an older image, so jobs start from the agent image until a rebuild finishes.`);
  check((await warm.getAttribute("data-warm-snapshot")) === "stale", "the warm section is not stale");
  check(!(await warm.getByText("Ready: key").isVisible()), "a snapshot on an older image reads as ready");
  await capture("05-stale", `section[aria-label="Warm snapshot of ${repo}"]`);
  note({ step: "a ready row built on an older image reads stale, and jobs use the image", currentImage: currentImage.slice(0, 12), olderImage: olderImage.slice(0, 12) });

  const log = join(runDir(), "logs/web.log");
  const refusals = () => (existsSync(log) ? readFileSync(log, "utf8").split("a scratch workspace has no access").length - 1 : 0);
  const before = refusals();
  await page.getByRole("button", { name: `Rebuild warm snapshot of ${repo}` }).click();
  await page.getByRole("status").getByText(`Rebuilding ${repo}'s warm snapshot.`).waitFor();
  await capture("06-rebuild", "main");
  const deadline = Date.now() + 30_000;
  let after = before;
  while (Date.now() < deadline && after <= before) {
    after = refusals();
    if (after <= before) await sleep(1_000);
  }
  check(after > before, "the local buildWarmSnapshot run never answered the Rebuild");
  const refused = `${after - before} new refusal(s) after ${before}`;
  check((await rows(`select count(*) from warm_snapshots where repo = '${repo}'`)) === "3", "the local build wrote a row; it should refuse before claiming");
  note({ step: "Rebuild started buildWarmSnapshot, which refuses locally before writing a row", log: refused.slice(0, 300) });
  await page.goto(reposPath(repo));
  await page.getByRole("button", { name: `Disable ${repo}` }).click();
  await row.getByText("Disabled", { exact: true }).waitFor();
  note({ step: "disabled the repo so the New job form keeps one default for later checks" });
  console.log(JSON.stringify({ ok: true, evidence: dashboard.evidence }));
} finally {
  await dashboard.close();
  await served.stop();
  await database.end();
}
