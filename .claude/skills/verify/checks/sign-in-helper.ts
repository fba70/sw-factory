import { openDashboard } from "../scripts/drive";
import { withoutOwnersGitHub } from "../scripts/fresh-state";
import { connectGitHubAs, OCTOCAT_ON_GITHUB, OWNER_EMAIL } from "../scripts/people";
import { runEnv } from "../scripts/run";

const env = runEnv();

await withoutOwnersGitHub();
const dashboard = await openDashboard("sign-in-helper");
const { page, note, capture } = dashboard;
const helper = page.locator("[data-oauth-app-urls]");
const origin = new URL(dashboard.base).origin;
const callback = `${origin}/api/auth/callback/github`;
const check = (ok: boolean, what: string, fact: Record<string, unknown> = {}) => {
  note({ check: what, ok, ...fact });
  if (!ok) throw new Error(`${what} ${JSON.stringify(fact)}`);
};

try {
  await page.goto("/settings/account");
  await helper.locator("summary").click();
  const urls = await helper.locator("code").allInnerTexts();
  check(JSON.stringify(urls) === JSON.stringify([origin, callback]), "an owner with no GitHub connection sees the two addresses for the OAuth app", { urls });
  check((await helper.getByRole("link", { name: "GitHub's developer settings" }).getAttribute("href")) === "https://github.com/settings/developers", "the helper links GitHub's developer settings");
  const html = await page.content();
  for (const name of ["GITHUB_CLIENT_SECRET", "BETTER_AUTH_SECRET"]) check(!html.includes(env[name] ?? name), `the page does not hold ${name}`);
  await dashboard.context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await helper.getByRole("button", { name: "Copy the Authorization callback URL" }).click();
  await helper.getByText("Copied").waitFor();
  check((await page.evaluate<string>("navigator.clipboard.readText()")) === callback, "the copy button copies the callback URL");
  await capture("01-account-oauth-urls", "main");

  // github.com is not faked for the dashboard's own process, so the browser stops at the authorize page.
  let authorize: URL | undefined;
  await page.route("https://github.com/**", (route) => {
    authorize = new URL(route.request().url());
    return route.fulfill({ contentType: "text/html", body: "<h1>GitHub</h1>" });
  });
  await page.getByRole("button", { name: "Connect GitHub" }).click();
  await page.waitForURL(/github\.com\/login\/oauth\/authorize/);
  const asked = { scope: authorize?.searchParams.get("scope"), redirect: authorize?.searchParams.get("redirect_uri"), client: authorize?.searchParams.get("client_id") };
  check(asked.scope === "read:user" && asked.redirect === callback && asked.client === env.GITHUB_CLIENT_ID, "Connect GitHub asks GitHub for the identity only, and returns to the callback", asked);

  const landed = await connectGitHubAs(OWNER_EMAIL, OCTOCAT_ON_GITHUB);
  check(landed.endsWith("/settings/account?github=connected"), "GitHub's callback, faked in this process, connects the account", { landed });
  await page.goto(new URL(landed, origin).pathname + new URL(landed, origin).search);
  await page.getByText("Connected as octocat").waitFor();
  await page.getByText("Your GitHub account is connected.").waitFor();
  check((await helper.count()) === 0, "the helper is gone once an account is connected");
  await capture("02-account-connected", "main");

  await page.getByRole("button", { name: "Disconnect GitHub" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Disconnect" }).click();
  await page.locator('[data-github-account="none"]').waitFor();
  check((await helper.count()) === 1, "Disconnect brings the helper back");
  console.log(JSON.stringify({ ok: true, evidence: dashboard.evidence }));
} finally {
  await dashboard.close();
  await withoutOwnersGitHub();
}
