/**
 * Takes the README screenshots of a run that demo-seed.ts filled: each page at 1440×900, scale 2, in the light and the
 * dark theme, into docs/images/. Then cuts docs/images/live-run.gif from the hero's recorded stream.
 *   bun .claude/skills/verify/scripts/demo-shots.ts [name…]     only the named shots, e.g. hero diff
 * The local factory runs no reconcile cron and its GitHub is a fake, so it records the readings the cron and GitHub's
 * webhook would have left, the way checks/health.ts does, before it shoots /health.
 */
import { createDatabase, recordHeartbeat } from "@factory/db";
import { webhookUrl } from "@factory/github";
import { webhookRequest } from "@factory/testing";
import { $ } from "bun";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { DEMO_REPOS, ENDING, PR_JOBS } from "./demo-jobs";
import { serveFakeGitHub } from "./fake-github";

const REPO_ROOT = join(import.meta.dir, "../../../..");
const RUN_DIR = process.env.VERIFY_RUN_DIR ?? join(REPO_ROOT, ".verify/current");
const DEMO_DIR = join(REPO_ROOT, ".verify/demo");
const OUT = join(REPO_ROOT, "docs/images");
const env = Object.fromEntries([...readFileSync(join(RUN_DIR, "env"), "utf8").matchAll(/^([A-Z_]+)=(.*)$/gm)].map((m) => [m[1]!, m[2]!]));
const base = env.VERIFY_BASE_URL ?? "";
const hero = JSON.parse(readFileSync(join(DEMO_DIR, "hero.json"), "utf8")) as { job: string; video: string; openedAt: number };
const rows = async (query: string) => (await $`${join(import.meta.dir, "db.sh")} rows ${query}`.quiet().text()).trim();
const jobPath = (id: string) => `/jobs/${encodeURIComponent(id)}`;
const panelJob = await rows(`select id from jobs where title = '${ENDING[0]?.title}'`);

type Shot = { name: string; path: string; ready: (page: Page) => Promise<void>; after?: (page: Page) => Promise<void> };
const heading = (name: string) => (page: Page) => page.getByRole("heading", { level: 1, name }).waitFor();

const SHOTS: Shot[] = [
  {
    name: "hero",
    path: jobPath(hero.job),
    ready: async (page) => {
      await page.getByText("Agent working").waitFor();
      await page.getByText("repeat-each=20").first().waitFor();
      await page.locator('ol[aria-label="Activity log"] + [role="status"]').evaluate((el) => {
        // The footer bar covers the last 56 px, so the working row is scrolled clear of it.
        el.scrollIntoView({ block: "end" });
        let scroller = el.parentElement;
        while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 4 && el.ownerDocument.defaultView?.getComputedStyle(scroller).overflowY !== "visible")) scroller = scroller.parentElement;
        (scroller ?? el.ownerDocument.scrollingElement)?.scrollBy({ top: 72 });
      });
    },
  },
  {
    name: "diff",
    path: jobPath(hero.job),
    ready: async (page) => {
      await page.getByRole("tab", { name: "Diff" }).click();
      await page.locator("text=PaymentStep.tsx >> visible=true").first().waitFor();
    },
  },
  { name: "home", path: "/", ready: async (page) => page.getByRole("region", { name: "New job" }).waitFor() },
  {
    name: "board",
    path: "/jobs?view=board",
    // Columns keep a 16rem minimum, so the collapsed sidebar lets five fit at 1440 px.
    ready: async (page) => {
      await page.locator("li[data-job]").first().waitFor();
      await page.getByRole("button", { name: "Collapse sidebar" }).click();
    },
    after: async (page) => page.getByRole("button", { name: "Expand sidebar" }).click(),
  },
  { name: "list", path: `/jobs?job=${encodeURIComponent(panelJob)}`, ready: async (page) => page.getByRole("complementary", { name: "Job" }).waitFor() },
  {
    name: "inbox",
    path: "/inbox",
    // Questions rank first; the list panel already shows one, so the inbox opens the PR that waits for review.
    ready: async (page) => {
      const review = PR_JOBS.find((job) => !job.pr.merge && job.pr.checks === "green")?.title ?? "";
      await page.getByRole("button", { name: `Details for ${review}` }).click();
      await page.getByRole("article", { name: review }).waitFor();
    },
  },
  { name: "spend", path: "/spend", ready: heading("Spend") },
  { name: "health", path: "/health", ready: heading("Health") },
];

/** The reconcile cron's last tick and sweep, and one webhook delivery from GitHub, as a running factory has them. */
async function healthReadings(served: Awaited<ReturnType<typeof serveFakeGitHub>>) {
  served.github.hookConfig = { url: webhookUrl(base), content_type: "json", secret: null, insecure_ssl: "0" };
  const delivery = JSON.stringify({ action: "completed", check_suite: { head_sha: "9f2c41d7e0b8a6c3f5d1e4b7a9c2d0f6e8b1a3c5", conclusion: "success", status: "completed" }, repository: { full_name: DEMO_REPOS[1], default_branch: "main" } });
  const answer = await fetch(webhookRequest(served.webhookSecret, "check_suite", delivery, { url: `${base}/api/github/webhook` }));
  if (answer.status !== 202) throw new Error(`the webhook delivery answered ${answer.status}`);
  const database = createDatabase(env.DATABASE_URL ?? "", 1);
  try {
    const now = new Date();
    await recordHeartbeat(database.db, { name: "sweep", detail: { listed: 9, group: { state: "counted", inGroup: 9, limit: 40 }, swept: {} } }, now);
    await recordHeartbeat(database.db, { name: "reconcile", detail: [{ name: "kicks", state: "ran" }, { name: "sweep", state: "ran" }, { name: "poll", state: "ran" }] }, now);
  } finally {
    await database.end();
  }
}

async function shoot(only: string[]) {
  mkdirSync(OUT, { recursive: true });
  const served = await serveFakeGitHub(Object.fromEntries(DEMO_REPOS.map((repo) => [repo, { installation: 7 }])));
  const browser = await chromium.launch();
  try {
    await healthReadings(served);
    for (const theme of ["light", "dark"] as const) {
      const context = await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: theme, storageState: join(RUN_DIR, "owner.json") });
      const page = await context.newPage();
      page.on("pageerror", (error) => console.error(`demo-shots: page error ${error.message}`));
      for (const shot of SHOTS.filter((s) => only.length === 0 || only.includes(s.name))) {
        await page.goto(shot.path);
        await shot.ready(page);
        await page.waitForLoadState("networkidle").catch(() => {});
        await page.mouse.move(0, 899);
        await page.waitForTimeout(800);
        const file = join(OUT, `${shot.name}-${theme}.png`);
        await page.screenshot({ path: file, animations: "disabled", caret: "hide" });
        console.log(`demo-shots: ${file} ${Math.round(statSync(file).size / 1024)} KB`);
        await shot.after?.(page);
      }
      await context.close();
    }
  } finally {
    await browser.close();
    await served.stop();
  }
}

/** 10 s of the hero's timeline from where its activity starts streaming, at 1200 px, through a generated palette. */
async function gif() {
  if (!existsSync(hero.video)) throw new Error(`no recording at ${hero.video}; run demo-seed.ts again`);
  const file = join(OUT, "live-run.gif");
  const start = Number(process.env.DEMO_GIF_START ?? 6);
  const seconds = Number(process.env.DEMO_GIF_SECONDS ?? 10);
  const speed = Number(process.env.DEMO_GIF_SPEED ?? 1.5);
  const filters = `setpts=PTS/${speed},fps=12,scale=1200:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`;
  await $`ffmpeg -y -loglevel error -ss ${start} -t ${seconds * speed} -i ${hero.video} -filter_complex ${filters} ${file}`;
  console.log(`demo-shots: ${file} ${Math.round(statSync(file).size / 1024)} KB`);
}

const only = process.argv.slice(2);
if (only.length === 0 || only.some((name) => name !== "gif")) await shoot(only.filter((name) => name !== "gif"));
if (only.length === 0 || only.includes("gif")) await gif();
