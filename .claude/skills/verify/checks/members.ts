import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { rebuildCheck, rows, table } from "../scripts/db";
import { type Dashboard, openDashboard } from "../scripts/drive";
import { freshSeat } from "../scripts/fresh-state";
import { inviteOnMembersPage, mailAfter, mailsTo, MEMBER_EMAIL, OWNER_EMAIL, removeOnMembersPage, seatRow, signInAs } from "../scripts/people";
import { pipelineRuns } from "../scripts/run";

const TURN_BUDGET_MS = 600_000;
const task = `verify members ${new Date().toISOString()}`;
const OWNER_ONLY = ["/settings", "/settings/harnesses", "/settings/members", "/settings/integrations", "/setup/github-app", "/repos"];
const HUBOT_ID = `(select id from users where email = '${MEMBER_EMAIL}')`;

await freshSeat(MEMBER_EMAIL);
const owner = await openDashboard("members");
const failures: string[] = [];
const expect = (ok: boolean, what: string, fact: Record<string, unknown> = {}) => {
  owner.note({ check: what, ok, ...fact });
  if (!ok) failures.push(what);
};
let member: Dashboard | undefined;

/** Hubot files a job, answers it and takes it over, so that the removal has a job to hand back. */
async function driveAJob({ page, capture }: Dashboard): Promise<string> {
  await page.goto("/");
  await page.getByRole("textbox", { name: "Task" }).fill(task);
  // Earlier checks may leave several repositories enabled, and then the composer asks which one.
  const repoChoice = page.getByRole("radiogroup", { name: "Repository" }).getByRole("radio");
  if ((await repoChoice.count()) > 1) await repoChoice.first().click();
  await page.getByRole("button", { name: "Start job" }).click();
  await page.waitForURL(/\/jobs\/[^/]+$/);
  const jobUrl = new URL(page.url()).pathname;
  const job = decodeURIComponent(jobUrl.split("/").at(-1) ?? "");

  const inbox = page.getByRole("region", { name: "Inbox items" });
  const question = inbox.getByRole("article", { name: task }).getByRole("region", { name: "Question" });
  await page.goto("/inbox");
  await inbox.getByRole("listitem").filter({ hasText: task }).getByRole("button", { name: "Details for" }).click({ timeout: TURN_BUDGET_MS });
  await question.waitFor();
  await capture("04-hubot-inbox", "main");
  await question.getByRole("textbox", { name: "Your answer" }).fill("Continue as before.");
  await inbox.getByRole("button", { name: "Send answer" }).click();
  await page.goto(jobUrl);
  const log = page.getByRole("list", { name: "Activity log" });
  await log.getByText("Turn 2 started").waitFor({ timeout: 60_000 });
  await log.getByText(/Turn 2 ended/).waitFor({ timeout: TURN_BUDGET_MS });
  await page.getByRole("region", { name: "Driver" }).getByRole("button", { name: "Take over" }).click();
  await page.getByRole("region", { name: "Driver" }).getByText("Taken over by you.").waitFor();
  await capture("05-hubot-took-over", "main");
  expect((await rows(`select coalesce(driver, '') = 'user:' || ${HUBOT_ID} from jobs where id = '${job}'`)) === "t", "hubot drives the job before removal");
  return job;
}

try {
  const seen = mailsTo(MEMBER_EMAIL).length;
  await inviteOnMembersPage(owner, MEMBER_EMAIL);
  await owner.capture("01-owner-invited-hubot", "main");
  await mailAfter(MEMBER_EMAIL, seen);
  expect((await seatRow(owner, MEMBER_EMAIL).getAttribute("data-state")) === "invited", "hubot's row is invited");

  await seatRow(owner, MEMBER_EMAIL).getByRole("button", { name: "Invite again" }).click();
  const again = owner.page.getByRole("alertdialog");
  expect((await again.innerText()).includes("They get another mail"), "Invite again asks first");
  await again.getByRole("button", { name: "Invite again" }).click();
  await mailAfter(MEMBER_EMAIL, seen + 1);
  expect((await rows(`select count(*) from members where email = '${MEMBER_EMAIL}'`)) === "1", "Invite again sends a second mail and keeps one seat");

  await removeOnMembersPage(owner, MEMBER_EMAIL, "Revoke");
  await owner.capture("02-owner-revoked", "main");
  await inviteOnMembersPage(owner, MEMBER_EMAIL);
  await signInAs(MEMBER_EMAIL, "hubot");
  expect((await rows(`select state || '|' || (user_id = ${HUBOT_ID}) from members where email = '${MEMBER_EMAIL}'`)) === "active|true", "the first sign-in makes hubot's seat active and binds it to the user");

  member = await openDashboard("members-hubot", { as: "hubot" });
  const { page } = member;
  await page.goto("/");
  const sidebar = page.getByRole("complementary", { name: "Sidebar" });
  const ownerLinks = await Promise.all(["Connect", "GitHub App", "Members", "Settings"].map((name) => sidebar.getByRole("link", { name }).count()));
  expect(ownerLinks.every((count) => count === 0), "hubot's sidebar shows no owner links", { ownerLinks });
  expect((await sidebar.getByRole("button", { name: `Account menu for ${MEMBER_EMAIL}` }).count()) === 1, "the sidebar names hubot");
  await member.capture("03-hubot-home");

  const job = pipelineRuns() ? await driveAJob(member) : undefined;

  for (const path of OWNER_ONLY) {
    const response = await page.goto(path);
    expect(response?.status() === 404, `${path} answers 404 to a member`, { status: response?.status() });
  }
  await member.capture("06-hubot-owner-page-404");
  const account = await page.goto("/settings/account");
  expect(account?.status() === 200, "a member opens their own account settings", { status: account?.status() });
  expect((await page.getByRole("navigation", { name: "Settings sections" }).count()) === 0, "a member's settings show no section nav, since Account is their only section");
  await member.capture("07-hubot-account-settings", "main");

  await owner.page.goto("/settings/members");
  await owner.capture("08-members-active", "main");
  await removeOnMembersPage(owner, MEMBER_EMAIL, "Remove");
  await owner.capture("09-owner-removed-hubot", "main");
  expect((await rows(`select count(*) from sessions where user_id = ${HUBOT_ID}`)) === "0", "hubot has no session left");
  if (job) {
    expect((await rows(`select coalesce(driver, '') from jobs where id = '${job}'`)) === "", "removal handed hubot's job back");
    const handBack = await rows(`select payload->>'how' || '|' || (payload->>'by' = 'user:' || (select user_id from owner_binding)) from events where job = '${job}' and type = 'driver.changed' order by seq desc limit 1`);
    expect(handBack === "force|true", "the hand back is a force hand back by the owner", { handBack });
  }
  await page.goto("/");
  expect(new URL(page.url()).pathname === "/sign-in", "hubot's next request is signed out", { landed: page.url() });

  await owner.page.goto("/activity");
  const list = owner.page.getByRole("list", { name: "Activity" });
  const activity = (await list.innerText()).split("\n");
  await owner.capture("10-activity", "main");
  for (const line of [`${OWNER_EMAIL} invited ${MEMBER_EMAIL}`, `${MEMBER_EMAIL} joined the team`, `${OWNER_EMAIL} removed ${MEMBER_EMAIL}`, `${OWNER_EMAIL} revoked the invite of ${MEMBER_EMAIL}`]) {
    expect(activity.some((row) => row.startsWith(line)), `activity shows "${line}"`);
  }
  expect((await list.getByRole("link", { name: MEMBER_EMAIL }).count()) === 0, "member rows have no link");

  const rebuild = rebuildCheck();
  writeFileSync(join(owner.evidence, "rebuild-check.txt"), rebuild.output);
  expect(rebuild.exitCode === 0, "db.ts rebuild-check is clean");
  writeFileSync(join(owner.evidence, "db-members.txt"), await table("select email, state, invited_at, joined_at, removed_at, version from members"));
  writeFileSync(join(owner.evidence, "db-member-events.txt"), await table("select seq, stream, stream_version, type, payload from events where stream like 'member:%' order by seq"));

  if (failures.length) throw new Error(`failed:\n${failures.join("\n")}`);
  console.log(JSON.stringify({ ok: true, evidence: [owner.evidence, member.evidence], ...(job ? { job } : { notChecked: "a member's job, answer and takeover, and the hand back on removal: they need the pipeline" }) }));
} finally {
  await member?.close();
  await owner.close();
  await freshSeat(MEMBER_EMAIL);
}
