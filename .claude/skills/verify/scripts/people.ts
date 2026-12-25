/** The two people a run knows, their mail, and the ways a check signs them in. */
import { createDatabase, type Database } from "@factory/db";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { authConfig } from "../../../../apps/web/src/auth";
import { connectGitHub, type GitHubProfile, HUBOT as HUBOT_ON_GITHUB, MEMBER_EMAIL, OCTOCAT as OCTOCAT_ON_GITHUB, OWNER_EMAIL, signIn, testAuth } from "../../../../apps/web/src/test-sign-in";
import type { Dashboard } from "./drive";
import { runDir, runEnv } from "./run";

export { HUBOT_ON_GITHUB, MEMBER_EMAIL, OCTOCAT_ON_GITHUB, OWNER_EMAIL };

async function onDatabase<T>(work: (database: Database, env: Record<string, string>) => Promise<T>): Promise<T> {
  const env = runEnv();
  const database = createDatabase(env.DATABASE_URL_UNPOOLED ?? "", 1);
  try {
    return await work(database, env);
  } finally {
    await database.end();
  }
}

function saveCookies(name: string, cookie: string, baseUrl: string): void {
  const cookies = cookie.split("; ").map((pair) => {
    const at = pair.indexOf("=");
    return { name: pair.slice(0, at), value: pair.slice(at + 1), domain: new URL(baseUrl).hostname, path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" };
  });
  writeFileSync(join(runDir(), `${name}.json`), JSON.stringify({ cookies, origins: [] }), { mode: 0o600 });
}

/**
 * Signs `email` in through the app's own Better Auth code in this process, and saves the browser state as `<run>/<name>.json`
 * for `openDashboard(check, { as: name })`. It is the short way in for a check about something else: checks/sign-in.ts
 * proves the pages and the mail.
 */
export const signInAs = (email: string, name: string): Promise<void> =>
  onDatabase(async ({ db }, env) => saveCookies(name, await signIn(testAuth(db, authConfig(env)), email), env.VERIFY_BASE_URL ?? ""));

/** Connects a GitHub account to `email`, with GitHub's answers faked in this process. The dashboard itself would call github.com. */
export const connectGitHubAs = (email: string, profile: GitHubProfile): Promise<string> =>
  onDatabase(async ({ db }, env) => {
    const site = testAuth(db, authConfig(env));
    return (await connectGitHub(site, await signIn(site, email), profile)).location;
  });

export interface SentMail {
  at: string;
  to: string;
  from: string;
  subject: string;
  body: string;
}

/** Every mail the dashboard sent in this run, as scripts/fake-mail.ts recorded it. */
export function mailsTo(email: string): SentMail[] {
  const file = join(runDir(), "mails.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as SentMail)
    .filter((mail) => mail.to === email);
}

/** Waits for the mail to `email` that follows the `seen` earlier ones: the app sends it after its answer. */
export async function mailAfter(email: string, seen: number, timeoutMs = 15_000): Promise<SentMail> {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(100)) {
    const mail = mailsTo(email)[seen];
    if (mail) return mail;
  }
  throw new Error(`no mail to ${email} within ${timeoutMs / 1_000} s`);
}

export const codeIn = (mail: SentMail): string => /^\d{6}/.exec(mail.subject)?.[0] ?? "";

export const seatRow = ({ page }: Dashboard, email: string) => page.getByRole("region", { name: "People with access" }).locator(`li[data-email="${email}"]`);

/** Invites `email` on the Members page and waits until its row says what happened to the mail. */
export async function inviteOnMembersPage(owner: Dashboard, email: string): Promise<void> {
  await owner.page.goto("/settings/members");
  await owner.page.getByRole("textbox", { name: "Email" }).fill(email);
  await owner.page.getByRole("button", { name: "Invite", exact: true }).click();
  await seatRow(owner, email).locator(`[data-invite-for="${email}"][data-mailed="true"]`).waitFor();
}

/** Removes a member, or revokes an open invite, the way the owner does on the Members page. */
export async function removeOnMembersPage(owner: Dashboard, email: string, verb: "Remove" | "Revoke"): Promise<void> {
  const { page } = owner;
  await page.goto("/settings/members");
  const row = seatRow(owner, email);
  if (verb === "Remove") {
    await row.getByRole("button", { name: `Actions for ${email}` }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
  } else await row.getByRole("button", { name: "Revoke" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: verb }).click();
  await page.locator(`li[data-email="${email}"][data-state="removed"]`).waitFor();
}

/** Makes hubot a member and leaves `hubot.json`, for a check that needs a member but is not about how one joins. */
export async function joinHubot(owner: Dashboard): Promise<void> {
  await inviteOnMembersPage(owner, MEMBER_EMAIL);
  await signInAs(MEMBER_EMAIL, "hubot");
}

if (import.meta.main) {
  const [name = "owner"] = process.argv.slice(2);
  if (name !== "owner" && name !== "hubot") throw new Error("usage: people.ts owner | hubot");
  await signInAs(name === "owner" ? OWNER_EMAIL : MEMBER_EMAIL, name);
  console.log(`signed in as ${name === "owner" ? OWNER_EMAIL : MEMBER_EMAIL}: ${join(runDir(), `${name}.json`)}`);
}
