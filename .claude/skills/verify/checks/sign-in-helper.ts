import { createDatabase, schema } from "@factory/db";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openDashboard } from "../scripts/drive";

const runDir = process.env.VERIFY_RUN_DIR ?? join(import.meta.dir, "../../../../.verify/current");
const env = Object.fromEntries([...readFileSync(join(runDir, "env"), "utf8").matchAll(/^([A-Z_]+)=(.*)$/gm)].map((m) => [m[1]!, m[2]!]));
const database = createDatabase(env.DATABASE_URL ?? "", 1);
const [binding] = await database.db.select().from(schema.ownerBinding);
if (!binding) throw new Error("the run has no owner binding; up.sh signs the owner in");

const dashboard = await openDashboard("sign-in-helper", { as: "anonymous" });
const { page, note, capture } = dashboard;
const helper = page.locator("[data-oauth-app-urls]");
const origin = new URL(dashboard.base).origin;

try {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Sign in with GitHub" }).waitFor();
  if ((await helper.count()) !== 0) throw new Error("the OAuth URL helper shows while an owner is bound");
  note({ step: "owner bound: no helper", ok: true });
  await capture("01-sign-in-owner-bound", "main");

  // Before the owner's first sign-in there is no binding row; the check removes it for the screenshot and puts it back.
  await database.db.delete(schema.ownerBinding);
  await page.reload();
  await helper.waitFor();
  const urls = await helper.locator("code").allInnerTexts();
  note({ step: "no owner yet: helper", urls, text: await helper.innerText() });
  if (JSON.stringify(urls) !== JSON.stringify([origin, `${origin}/api/auth/callback/github`])) throw new Error(`the helper shows ${JSON.stringify(urls)}`);
  if (!(await helper.getByRole("link", { name: "GitHub's developer settings" }).getAttribute("href"))?.startsWith("https://github.com/settings/developers")) throw new Error("the developer settings link is wrong");
  const pageText = await page.locator("main").innerText();
  for (const secret of [env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET, env.BETTER_AUTH_SECRET, env.FACTORY_OWNER_GITHUB_LOGIN].filter(Boolean)) {
    if (pageText.includes(secret!)) throw new Error("the pre-auth page shows a configured value besides the two URLs");
  }
  await dashboard.context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await helper.getByRole("button", { name: "Copy the Authorization callback URL" }).click();
  await helper.getByText("Copied").waitFor();
  const copied = await page.evaluate<string>("navigator.clipboard.readText()");
  note({ step: "copied the callback URL", copied });
  if (copied !== `${origin}/api/auth/callback/github`) throw new Error(`the copy button copied ${copied}`);
  await capture("02-sign-in-no-owner", "main");
  console.log(JSON.stringify({ ok: true, evidence: dashboard.evidence }));
} finally {
  await database.db.insert(schema.ownerBinding).values(binding).onConflictDoNothing();
  await dashboard.close();
  await database.end();
}
