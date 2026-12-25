import { setTimeout as sleep } from "node:timers/promises";
import type { Page } from "playwright";
import { rows } from "../scripts/db";
import { type Dashboard, openDashboard } from "../scripts/drive";
import { freshLimits, freshSeat } from "../scripts/fresh-state";
import { codeIn, inviteOnMembersPage, mailAfter, mailsTo, MEMBER_EMAIL, OWNER_EMAIL, removeOnMembersPage } from "../scripts/people";

const STRANGER = "stranger@example.com";
/** Longer than the fake mail service ever takes, so a mail that must not go has had its time. */
const NO_MAIL_MS = 2_000;
const PHONE = { width: 390, height: 844 };

await freshSeat(MEMBER_EMAIL);
await freshLimits();
const visitor = await openDashboard("sign-in", { as: "anonymous", browser: { colorScheme: "light" } });
const dark = await openDashboard("sign-in-dark", { as: "anonymous", browser: { colorScheme: "dark" } });
const phone = await openDashboard("sign-in-phone", { as: "anonymous", browser: { viewport: PHONE, deviceScaleFactor: 2 } });
const owner = await openDashboard("sign-in-owner");
const people: Dashboard[] = [visitor, dark, phone, owner];
const failures: string[] = [];
const expect = (ok: boolean, what: string, fact: Record<string, unknown> = {}) => {
  visitor.note({ check: what, ok, ...fact });
  if (!ok) failures.push(what);
};
const pathOf = (page: Page) => new URL(page.url()).pathname + new URL(page.url()).search;
const codeForm = (page: Page) => page.getByRole("form", { name: "Enter your code" });
const wrongFor = (code: string) => (code === "000000" ? "000001" : "000000");
const focused = (page: Page) => page.evaluate<string | null>("document.activeElement?.getAttribute('name') ?? null");
const overflowOf = (page: Page) => page.evaluate<number>("document.documentElement.scrollWidth - window.innerWidth");

async function askForCode(page: Page, email: string): Promise<void> {
  await page.getByRole("textbox", { name: "Email" }).fill(email);
  await page.getByRole("button", { name: "Email me a code" }).click();
  await codeForm(page).waitFor();
}

async function enterCode(page: Page, code: string): Promise<void> {
  await page.getByRole("textbox", { name: "Code" }).fill(code);
  await codeForm(page).getByRole("button", { name: "Sign in" }).click();
}

const signedIn = (page: Page, email: string) => page.getByRole("button", { name: `Account menu for ${email}` }).first();

/** What the code step says, with the address taken out: it must not tell a stranger from the owner. */
async function codeStep(page: Page, email: string): Promise<string> {
  return (await page.locator("body").ariaSnapshot()).replaceAll(email, "<email>");
}

try {
  const { page } = visitor;
  await page.goto("/settings/members");
  expect(pathOf(page) === "/sign-in?next=%2Fsettings%2Fmembers", "a signed-out visitor lands on /sign-in with the way back", { landed: pathOf(page) });
  await page.getByRole("textbox", { name: "Email" }).waitFor();
  await sleep(500);
  expect((await focused(page)) === "email", "the email field has the focus when the page opens");
  expect(await page.getByRole("button", { name: "I have a code" }).isDisabled(), "\"I have a code\" waits for an address");
  await visitor.capture("01-email-step");

  const beforeOwner = mailsTo(OWNER_EMAIL).length;
  for (let i = 0; i < 5 && (await focused(page)) !== "email"; i++) await page.keyboard.press("Tab");
  await page.keyboard.type(OWNER_EMAIL);
  await page.keyboard.press("Enter");
  await codeForm(page).waitFor();
  expect((await focused(page)) === "code", "the keyboard alone reaches the code field");
  const ownerStep = await codeStep(page, OWNER_EMAIL);
  const mail = await mailAfter(OWNER_EMAIL, beforeOwner);
  const code = codeIn(mail);
  expect(/^\d{6} is your sign-in code$/.test(mail.subject) && mail.body.includes(code), "the owner's mail carries a six-digit code", { subject: mail.subject.replace(code, "<code>") });
  await visitor.capture("02-code-step");

  await enterCode(page, wrongFor(code));
  const alert = codeForm(page).getByRole("alert");
  await alert.waitFor();
  expect((await alert.innerText()) === "That code is not right. Check it, or ask for a new one.", "a wrong code says so", { error: await alert.innerText() });
  const field = page.getByRole("textbox", { name: "Code" });
  expect((await field.getAttribute("aria-invalid")) === "true" && (await field.getAttribute("aria-describedby")) === (await alert.getAttribute("id")), "the field names its error for a screen reader");
  expect(pathOf(page).startsWith("/sign-in"), "a wrong code stays on the page");
  await visitor.capture("03-wrong-code");
  await enterCode(page, code);
  await page.waitForURL((url) => url.pathname === "/settings/members");
  await signedIn(page, OWNER_EMAIL).waitFor();
  expect(true, "the right code lands on the page that was asked for");
  const cookie = (await visitor.context.cookies()).find((c) => c.name.includes("session_token"));
  expect(cookie?.httpOnly === true && cookie.sameSite === "Lax", "the session cookie is out of reach of page scripts", { name: cookie?.name });
  await visitor.capture("04-signed-in");

  await signedIn(page, OWNER_EMAIL).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.waitForURL((url) => url.pathname === "/sign-in");
  await page.goto("/settings/members");
  expect(pathOf(page).startsWith("/sign-in?next="), "after Sign out the pages are shut again");
  await page.getByRole("textbox", { name: "Email" }).fill(OWNER_EMAIL);
  await page.getByRole("button", { name: "I have a code" }).click();
  await enterCode(page, code);
  await alert.waitFor();
  expect(pathOf(page).startsWith("/sign-in"), "a used code does not work twice", { error: await alert.innerText() });

  await page.getByRole("button", { name: "Use another email or ask for a new code" }).click();
  await askForCode(page, STRANGER);
  expect((await codeStep(page, STRANGER)) === ownerStep, "an address with no access sees the very same code step");
  await sleep(NO_MAIL_MS);
  expect(mailsTo(STRANGER).length === 0, "an address with no access gets no mail");
  await enterCode(page, "123456");
  await alert.waitFor();
  expect((await alert.innerText()) === "That code is not right. Check it, or ask for a new one.", "an address with no access gets the same answer to a code");
  expect((await rows(`select count(*) from users where email = '${STRANGER}'`)) === "0", "an address with no access leaves no user");

  // The code is asked for in one browser and entered in another, through "I have a code".
  await dark.page.goto("/sign-in?next=%2Fjobs");
  await dark.capture("01-email-step");
  const beforeDark = mailsTo(OWNER_EMAIL).length;
  await askForCode(dark.page, OWNER_EMAIL);
  await dark.capture("02-code-step");
  const other = codeIn(await mailAfter(OWNER_EMAIL, beforeDark));
  await enterCode(dark.page, wrongFor(other));
  await codeForm(dark.page).getByRole("alert").waitFor();
  await dark.capture("03-wrong-code");
  await phone.page.goto("/sign-in?next=%2Fjobs");
  expect((await overflowOf(phone.page)) <= 0, "the email step fits a 390 px phone");
  await phone.capture("01-email-step");
  await phone.page.getByRole("textbox", { name: "Email" }).fill(OWNER_EMAIL);
  await phone.page.getByRole("button", { name: "I have a code" }).click();
  await codeForm(phone.page).waitFor();
  expect((await overflowOf(phone.page)) <= 0, "the code step fits a 390 px phone");
  await phone.capture("02-code-step");
  expect(mailsTo(OWNER_EMAIL).length === beforeDark + 1, "\"I have a code\" sends no mail");
  await enterCode(phone.page, other);
  await phone.page.waitForURL((url) => url.pathname === "/jobs");
  expect(true, "\"I have a code\" signs in with a code that another browser asked for");

  for (const [who, path, shot] of [[phone, "/settings/account", "03-account"], [phone, "/settings/members", "04-members"]] as const) {
    await who.page.goto(path);
    await who.page.getByRole("heading", { level: 1 }).first().waitFor({ state: "attached" });
    expect((await overflowOf(who.page)) <= 0, `${path} fits a 390 px phone`);
    await who.capture(shot);
  }

  const beforeInvite = mailsTo(MEMBER_EMAIL).length;
  await inviteOnMembersPage(owner, MEMBER_EMAIL);
  await owner.capture("01-invited", "main");
  const invite = await mailAfter(MEMBER_EMAIL, beforeInvite);
  expect(invite.subject === "You are invited to Marshal Factory" && invite.body.includes(`${owner.base}/sign-in`), "the invite mail links the sign-in page", { subject: invite.subject });
  expect(!/\d{6}/.test(invite.subject), "the invite mail carries no code");
  const hubot = await openDashboard("sign-in-hubot", { as: "anonymous" });
  people.push(hubot);
  await hubot.page.goto("/sign-in");
  await askForCode(hubot.page, MEMBER_EMAIL);
  await enterCode(hubot.page, codeIn(await mailAfter(MEMBER_EMAIL, beforeInvite + 1)));
  await signedIn(hubot.page, MEMBER_EMAIL).waitFor();
  expect(pathOf(hubot.page) === "/", "an invited address signs in with a code and lands on Home", { landed: pathOf(hubot.page) });
  expect((await rows(`select state from members where email = '${MEMBER_EMAIL}'`)) === "active", "the first sign-in accepts the invite");
  await hubot.capture("01-home");
  expect((await hubot.page.goto("/settings/members"))?.status() === 404, "a member cannot open the owner's Members page");
  expect((await hubot.page.goto("/settings/account"))?.status() === 200, "a member opens their own account page");
  await hubot.capture("02-account");

  await removeOnMembersPage(owner, MEMBER_EMAIL, "Remove");
  await hubot.page.goto("/jobs");
  expect(pathOf(hubot.page) === "/sign-in?next=%2Fjobs", "a removed member's next request is signed out", { landed: pathOf(hubot.page) });
  const beforeRemoved = mailsTo(MEMBER_EMAIL).length;
  await askForCode(hubot.page, MEMBER_EMAIL);
  await sleep(NO_MAIL_MS);
  expect(mailsTo(MEMBER_EMAIL).length === beforeRemoved, "a removed member gets no code");

  await owner.page.emulateMedia({ colorScheme: "dark" });
  for (const [path, shot] of [["/settings/members", "02-members-dark"], ["/settings/account", "03-account-dark"]] as const) {
    await owner.page.goto(path);
    await owner.page.waitForLoadState("networkidle").catch(() => {});
    await owner.capture(shot);
  }
  await owner.page.emulateMedia({ colorScheme: "light" });
  await owner.page.goto("/settings/account");
  await owner.page.waitForLoadState("networkidle").catch(() => {});
  await owner.capture("04-account-light");

  if (failures.length) throw new Error(`failed:\n${failures.join("\n")}`);
  console.log(JSON.stringify({ ok: true, evidence: people.map((person) => person.evidence) }));
} finally {
  for (const person of people) await person.close();
  await freshSeat(MEMBER_EMAIL);
  await freshLimits();
}
