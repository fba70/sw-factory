import { createDatabase } from "@factory/db";
import { REQUIRED_APP_CONFIG } from "@factory/github";
import { webhookRequest } from "@factory/testing";
import { sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openDashboard } from "../scripts/drive";
import { serveFakeGitHub } from "../scripts/fake-github";

const runDir = process.env.VERIFY_RUN_DIR ?? join(import.meta.dir, "../../../../.verify/current");
const env = Object.fromEntries([...readFileSync(join(runDir, "env"), "utf8").matchAll(/^([A-Z_]+)=(.*)$/gm)].map((m) => [m[1]!, m[2]!]));
const database = createDatabase(env.DATABASE_URL ?? "", 1);
const githubDeliveries = async () =>
  Number((await database.db.execute<{ count: number }>(sql`select count(*) as count from events where type = 'delivery.recorded' and stream like 'delivery:github:%'`)).rows[0]?.count);
if ((await githubDeliveries()) !== 0) throw new Error("the webhook check needs a run with no GitHub delivery yet: run it before health.ts and repositories.ts");

const served = await serveFakeGitHub({ "acme/web": { installation: 7 } });
const dashboard = await openDashboard("webhook-setup");
const { page, note, capture } = dashboard;
const hookUrl = `${new URL(dashboard.base).origin}/api/github/webhook`;
served.github.hookConfig = { url: hookUrl, content_type: "json", secret: served.webhookSecret, insecure_ssl: "0" };
served.github.appEvents = [...REQUIRED_APP_CONFIG.events];

try {
  await page.goto("/setup/github-app");
  const card = page.locator("[data-webhook-health]");
  await card.waitFor();
  if ((await card.getAttribute("data-webhook-health")) !== "waiting") throw new Error(`with no delivery the webhook reads ${await card.getAttribute("data-webhook-health")}`);
  const waiting = await card.innerText();
  for (const expected of ["Waiting for the first delivery", "next push or pull request event", "If none ever arrives, check that Active is ticked", "Reset webhook"]) {
    if (!waiting.includes(expected)) throw new Error(`the waiting card lacks "${expected}": ${waiting}`);
  }
  if ((await page.getByText("Remaining steps on GitHub").count()) !== 0 || waiting.includes("No API can set it")) throw new Error("the page still lists Tick Active as a step");
  if ((await page.getByRole("button", { name: "Configure webhook" }).count()) + (await page.getByRole("button", { name: "Rotate the webhook secret" }).count()) !== 0) throw new Error("the old button names are still on the page");
  note({ step: "no delivery yet: waiting", health: "waiting" });
  await capture("01-webhook-waiting", "main");
  await card.screenshot({ path: join(dashboard.evidence, "01-webhook-waiting-card.png") });

  await page.getByRole("button", { name: "Reset webhook" }).click();
  await page.getByRole("alertdialog").waitFor();
  const dialog = await page.getByRole("alertdialog").innerText();
  note({ step: "reset asks first", dialog });
  await capture("02-reset-dialog");
  await page.getByRole("alertdialog").getByRole("button", { name: "Keep the webhook" }).click();

  const body = JSON.stringify({ ref: "refs/heads/feature", after: "a".repeat(40), repository: { full_name: "acme/web", default_branch: "main" }, installation: { id: 7 } });
  const answer = await fetch(webhookRequest(served.webhookSecret, "push", body, { url: hookUrl }));
  note({ step: "signed push delivery", status: answer.status });
  if (answer.status !== 202) throw new Error(`the webhook answered ${answer.status}`);
  if ((await githubDeliveries()) !== 1) throw new Error("the delivery was not recorded");

  await page.reload();
  await card.waitFor();
  if ((await card.getAttribute("data-webhook-health")) !== "working") throw new Error(`after a delivery the webhook reads ${await card.getAttribute("data-webhook-health")}`);
  const working = await card.innerText();
  if (!working.includes("Working: deliveries arrive signed") || working.includes("Waiting for the first delivery")) throw new Error(`the working card reads: ${working}`);
  note({ step: "a delivery arrived: working", health: "working" });
  await capture("03-webhook-working", "main");
  await card.screenshot({ path: join(dashboard.evidence, "03-webhook-working-card.png") });
  console.log(JSON.stringify({ ok: true, evidence: dashboard.evidence }));
} finally {
  await dashboard.close();
  await served.stop();
  await database.end();
}
