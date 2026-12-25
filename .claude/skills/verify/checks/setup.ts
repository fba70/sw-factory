import { BaseSnapshotBuildId, ProvisionHash, SandboxGroupId, SnapshotId, type SetupStepId, type SetupStepState } from "@factory/core";
import { createDatabase, saveGitHubApp, schema, sealingKeysFrom, setWebhookSecret } from "@factory/db";
import { randomBytes, randomUUID } from "node:crypto";
import { rows } from "../scripts/db";
import { openDashboard } from "../scripts/drive";
import { withoutOwnersGitHub } from "../scripts/fresh-state";
import { connectGitHubAs, OCTOCAT_ON_GITHUB, OWNER_EMAIL } from "../scripts/people";
import { runEnv } from "../scripts/run";

const env = runEnv();
const database = createDatabase(env.DATABASE_URL_UNPOOLED ?? "", 1);
const keys = sealingKeysFrom(env);
const WEBHOOK_SECRET = "verify-setup";

if ((await rows("select (select count(*) from github_app) + (select count(*) from jobs) + (select count(*) from base_snapshots)")) !== "0") throw new Error("the setup check needs a fresh run: down.ts, then up.ts, then run it before any other check");

const dashboard = await openDashboard("setup");
const { page, note, capture } = dashboard;

async function statesOnSetup(): Promise<Record<SetupStepId, SetupStepState>> {
  await page.goto("/setup");
  const steps = await page.locator("[data-step]").evaluateAll((items) => items.map((item) => [item.getAttribute("data-step"), item.getAttribute("data-state")]));
  return Object.fromEntries(steps) as Record<SetupStepId, SetupStepState>;
}

function expectStates(step: string, actual: Record<string, string>, expected: Record<SetupStepId, SetupStepState>) {
  note({ step, states: actual });
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${step}: expected ${JSON.stringify(expected)}, page shows ${JSON.stringify(actual)}`);
}

const FRESH = { sign_in: "done", github_account: "todo", backup_key: "todo", github_app: "todo", install_app: "todo", provider: "done", base_snapshot: "todo", repo: "done", first_job: "todo", linear: "todo", slack: "todo" } as const;

try {
  await page.goto("/");
  const setupCard = page.locator("[data-setup-card]");
  await setupCard.waitFor();
  note({ step: "sidebar setup card", name: await setupCard.getAttribute("aria-label") });
  await capture("01-home-fresh");
  await setupCard.click();
  await page.waitForURL(/\/setup$/);
  expectStates("fresh", await statesOnSetup(), FRESH);
  await capture("02-setup-fresh");

  await page.goto("/settings/harnesses");
  await page.getByRole("link", { name: "Setup" }).click();
  await page.waitForURL(/\/setup$/);
  note({ step: "header link reaches /setup", ok: true });

  await page.goto("/setup");
  const next = page.locator("li[data-next]");
  if ((await next.getAttribute("data-step")) !== "github_account") throw new Error(`the next step is ${await next.getAttribute("data-step")}, not github_account`);
  if ((await page.locator('[data-step="github_app"]').getByRole("link").count()) !== 0) throw new Error("the GitHub App step offers a link before a GitHub account is connected");
  await next.getByRole("link", { name: "Connect GitHub" }).click();
  await page.waitForURL((url) => url.pathname === "/settings/account");
  await page.getByRole("button", { name: "Connect GitHub" }).waitFor();
  note({ step: "the GitHub account step links to /settings/account", ok: true });
  await page.goto("/setup/github-app");
  await page.getByRole("link", { name: "Connect your GitHub account" }).waitFor();
  await capture("02a-github-app-needs-account", "main");
  await connectGitHubAs(OWNER_EMAIL, OCTOCAT_ON_GITHUB);
  expectStates("GitHub account connected", await statesOnSetup(), { ...FRESH, github_account: "done" });
  await page.goto("/setup/github-app");
  await page.getByRole("button", { name: "Create GitHub App" }).waitFor();
  await capture("02b-github-app-can-be-created", "main");
  await page.goto("/setup");
  await capture("02c-setup-github-connected");

  const keyStep = page.locator("li[data-next]");
  if ((await keyStep.getAttribute("data-step")) !== "backup_key") throw new Error(`the next step is ${await keyStep.getAttribute("data-step")}, not backup_key`);
  await keyStep.getByRole("link", { name: "Back up key" }).click();
  await page.waitForURL((url) => url.pathname === "/setup/encryption-key");
  await page.locator('[data-key-backup="none"]').waitFor();
  const keyPage = await page.locator("main").innerText();
  if (!keyPage.includes("Environment Variables") || keyPage.includes(env.FACTORY_ENCRYPTION_KEY ?? "no key in the run env")) throw new Error("the key page must say where the key is and never show the key");
  await capture("02d-key-not-backed-up", "main");
  await page.getByRole("button", { name: "I've saved it" }).click();
  await page.locator('[data-key-backup="confirmed"]').waitFor();
  await capture("02e-key-backed-up", "main");
  const confirmations = (await rows("select payload::text from events where type = 'key_backup.confirmed'")).split("\n").filter(Boolean);
  if (confirmations.length !== 1 || confirmations[0]!.includes(env.FACTORY_ENCRYPTION_KEY ?? "no key in the run env")) throw new Error(`expected one key_backup.confirmed without the key, found ${JSON.stringify(confirmations)}`);
  note({ step: "key backup confirmed through the page", events: confirmations });
  const started = { ...FRESH, github_account: "done", backup_key: "done" } as const;
  expectStates("key backed up", await statesOnSetup(), started);
  await capture("02f-setup-key-done");

  await database.db.insert(schema.baseSnapshots).values({
    id: BaseSnapshotBuildId.parse(`base_${randomUUID()}`),
    provisionHash: ProvisionHash.parse(randomBytes(32).toString("hex")),
    status: "failed",
    error: "verify: seeded failure",
    finishedAt: new Date(),
  });
  const failed = await statesOnSetup();
  expectStates("base snapshot failed", failed, started);
  const failedDetail = await page.locator('[data-step="base_snapshot"]').innerText();
  if (!failedDetail.includes("The last build failed")) throw new Error(`base snapshot step reads ${failedDetail}`);
  await capture("03-setup-base-failed");

  await page.goto("/");
  await page.getByRole("textbox", { name: "Task" }).fill(`verify setup ${new Date().toISOString()}`);
  await page.getByRole("button", { name: "Start job" }).click();
  await page.waitForURL(/\/jobs\/[^/]+$/);
  note({ step: "filed the first job through the form", job: decodeURIComponent(page.url().split("/").at(-1) ?? "") });
  await database.db.insert(schema.baseSnapshots).values({
    id: BaseSnapshotBuildId.parse(`base_${randomUUID()}`),
    provisionHash: ProvisionHash.parse(randomBytes(32).toString("hex")),
    status: "ready",
    sandboxGroupId: SandboxGroupId.parse("sbg-local000000000000000"),
    snapshotId: SnapshotId.parse("snp-verify0000000000000"),
    finishedAt: new Date(),
  });
  expectStates("job filed, base snapshot ready", await statesOnSetup(), { ...started, base_snapshot: "done", first_job: "done" });
  await capture("04-setup-job-filed");

  await saveGitHubApp(
    database.db,
    keys,
    { appId: 1, slug: "marshal-factory-verify", htmlUrl: "https://github.com/apps/marshal-factory-verify", ownerLogin: "octocat", clientId: "Iv1.verify" },
    { clientSecret: "verify", webhookSecret: null, privateKey: "verify" },
  );
  await setWebhookSecret(database.db, keys, WEBHOOK_SECRET);
  expectStates("app created, secret stored", await statesOnSetup(), { ...started, github_app: "done", install_app: "done", base_snapshot: "done", first_job: "done" });
  const summary = await page.locator("[data-setup-remaining]").getAttribute("data-setup-remaining");
  if (summary !== "0") throw new Error(`setup reports ${summary} steps left`);
  await capture("06-setup-complete");

  await page.goto("/");
  await page.getByRole("button", { name: "Start job" }).waitFor();
  if ((await page.locator("[data-setup-card]").count()) !== 0) throw new Error("the sidebar still shows the setup card after every step is done");
  await capture("07-home-complete");
  note({ step: "the sidebar drops the setup card once complete", ok: true });

  await page.goto("/settings/account");
  await page.getByRole("button", { name: "Disconnect GitHub" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Disconnect" }).click();
  await page.locator('[data-github-account="none"]').waitFor();
  expectStates("GitHub account disconnected", await statesOnSetup(), { ...started, github_account: "todo", github_app: "done", install_app: "done", base_snapshot: "done", first_job: "done" });
  await capture("08-setup-github-disconnected");
  console.log(JSON.stringify({ ok: true, evidence: dashboard.evidence }));
} finally {
  await withoutOwnersGitHub();
  await dashboard.close();
  await database.end();
}
