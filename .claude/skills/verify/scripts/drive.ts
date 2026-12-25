import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, type BrowserContext, type BrowserContextOptions, chromium, type Page } from "playwright";
import { runDir, runEnv } from "./run";

function currentRun(): { dir: string; baseUrl: string } {
  const dir = runDir();
  return { dir, baseUrl: runEnv(dir).VERIFY_BASE_URL ?? "" };
}

export interface Dashboard {
  page: Page;
  context: BrowserContext;
  base: string;
  /** Where this invocation's artifacts go: `<run>/evidence/<check>/<HHMMSS>/`. */
  evidence: string;
  /** Saves `<step>.png` and `<step>.aria.txt` of the page (or of `scope`) and returns the ARIA snapshot. */
  capture: (step: string, scope?: string) => Promise<string>;
  /** Records one proof line in `<check>/proof.jsonl`. */
  note: (fact: Record<string, unknown>) => void;
  close: () => Promise<void>;
}

/**
 * Opens the dashboard signed in as the owner, signed out with `{ as: "anonymous" }`, or as anyone whose browser state is in `<run>/<as>.json`.
 * `browser` passes viewport, scale and color scheme to the context. Console and failed requests go to the evidence folder.
 */
export async function openDashboard(check: string, { as = "owner", browser: options = {} }: { as?: string; browser?: BrowserContextOptions } = {}): Promise<Dashboard> {
  const run = currentRun();
  const evidence = join(run.dir, "evidence", check, new Date().toTimeString().slice(0, 8).replaceAll(":", ""));
  mkdirSync(evidence, { recursive: true });
  const browser: Browser = await chromium.launch();
  const context = await browser.newContext({ ...options, baseURL: run.baseUrl, ...(as === "anonymous" ? {} : { storageState: join(run.dir, `${as}.json`) }) });
  await context.tracing.start({ screenshots: true, snapshots: true });
  const page = await context.newPage();
  const log = join(evidence, "browser.log");
  page.on("console", (message) => appendFileSync(log, `${new Date().toISOString()} console.${message.type()} ${message.text()}\n`));
  page.on("pageerror", (error) => appendFileSync(log, `${new Date().toISOString()} pageerror ${error.message}\n`));
  page.on("requestfailed", (request) => appendFileSync(log, `${new Date().toISOString()} requestfailed ${request.method()} ${request.url()} ${request.failure()?.errorText ?? ""}\n`));
  page.on("response", (response) => {
    if (response.status() >= 400) appendFileSync(log, `${new Date().toISOString()} http ${response.status()} ${response.request().method()} ${response.url()}\n`);
  });

  return {
    page,
    context,
    base: run.baseUrl,
    evidence,
    async capture(step, scope = "body") {
      const aria = await page.locator(scope).first().ariaSnapshot();
      writeFileSync(join(evidence, `${step}.aria.txt`), `${page.url()}\n${aria}\n`);
      await page.screenshot({ path: join(evidence, `${step}.png`), fullPage: true });
      return aria;
    },
    note(fact) {
      appendFileSync(join(evidence, "proof.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), ...fact })}\n`);
    },
    async close() {
      await context.tracing.stop({ path: join(evidence, "trace.zip") });
      await browser.close();
    },
  };
}

/** `/repos` with these repositories' cards expanded, so their recipe, snapshot, policy and secrets are on the page. */
export const reposPath = (...repos: string[]) => `/repos?${repos.map((repo) => `open=${encodeURIComponent(repo)}`).join("&")}`;

/** The Home composer's `Repository` choice, the pill the owner clicks. */
export const repoPill = (page: Page, repo: string) => page.getByRole("radiogroup", { name: "Repository" }).getByRole("radio", { name: repo, exact: true });

/** Picks a harness and one of its models in the Home composer's `Harness and model` picker. */
export async function pickHarness(page: Page, harness: string, model = "Default model") {
  await page.getByRole("combobox", { name: "Harness and model" }).click();
  await page.getByRole("group", { name: new RegExp(`^${harness}`) }).getByRole("option", { name: model, exact: true }).click();
}

/** The harness id and model id the Home composer would post, read from the fields it submits. */
export async function composerPreset(page: Page): Promise<[harness: string, model: string]> {
  const form = page.locator("form").filter({ has: page.getByRole("textbox", { name: "Task" }) });
  return [await form.locator('input[name="harness"]').inputValue(), await form.locator('input[name="model"]').inputValue()];
}

if (import.meta.main) {
  const [path = "/", check = "snapshot"] = process.argv.slice(2);
  const dashboard = await openDashboard(check);
  try {
    await dashboard.page.goto(path);
    await dashboard.page.waitForLoadState("networkidle").catch(() => {});
    console.log(await dashboard.capture(path.replace(/[^a-z0-9]+/gi, "_") || "root"));
    console.error(`evidence in ${dashboard.evidence}`);
  } finally {
    await dashboard.close();
  }
}

/** Opens the item's details in the inbox, once it is there. The list folds the items past the first 12 of a group. */
export async function openInboxItem(page: Page, text: string, timeout: number) {
  const inbox = page.getByRole("region", { name: "Inbox items" });
  const item = inbox.getByRole("listitem").filter({ hasText: text });
  const folded = inbox.getByRole("button", { name: /^Show \d+ more items$/ });
  await item.or(folded).first().waitFor({ timeout });
  if (await folded.isVisible()) await folded.click();
  await item.getByRole("button", { name: "Details for" }).click({ timeout });
}
