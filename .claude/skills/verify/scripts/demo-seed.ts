/**
 * Fills a fresh verify run with believable demo state for the README: three acme repositories, every harness connected,
 * setup complete, and jobs in every column of the board, filed through the dashboard the way the owner would. Each job's
 * turn replays a scripted session from demo-jobs.ts through the real driver (see demo-agent.ts), and the PR jobs get
 * their PRs on the fake GitHub (see demo-pr.ts). Start the run with
 *   FACTORY_LOCAL_FIXTURE=<repo>/.verify/demo/agent.acp.jsonl up.sh
 * then run this, then demo-shots.ts. It records the hero job's timeline while it streams to .verify/demo/hero.webm.
 */
import { RECIPE_PATH } from "@factory/core";
import { jobKeyOf } from "@factory/db";
import { uuidOf } from "@factory/sources";
import { $ } from "bun";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Page } from "playwright";
import { demoFixture } from "./demo-agent";
import { DEMO_REPOS, type DemoJob, ENDING, HERO, HERO_BASE, HERO_FILES, PR_JOBS, QUEUED, RUNNING, TRIAL_REPOS } from "./demo-jobs";
import { demoPrs } from "./demo-pr";
import { composerPreset, openDashboard, pickHarness, repoPill, reposPath } from "./drive";
import { serveFakeGitHub } from "./fake-github";

const REPO_ROOT = join(import.meta.dir, "../../../..");
const RUN_DIR = process.env.VERIFY_RUN_DIR ?? join(REPO_ROOT, ".verify/current");
const DEMO_DIR = join(REPO_ROOT, ".verify/demo");
const env = Object.fromEntries([...(await Bun.file(join(RUN_DIR, "env")).text()).matchAll(/^([A-Z_]+)=(.*)$/gm)].map((m) => [m[1]!, m[2]!]));
const FIXTURE = env.FACTORY_LOCAL_FIXTURE ?? "";
if (FIXTURE !== join(DEMO_DIR, "agent.acp.jsonl")) throw new Error(`start the run with FACTORY_LOCAL_FIXTURE=${join(DEMO_DIR, "agent.acp.jsonl")}, so each job replays its own script`);
const db = join(import.meta.dir, "db.sh");
const rows = async (query: string) => (await $`${db} rows ${query}`.quiet().text()).trim();
/** The harness form checks each provider's key shape; nothing calls the provider locally. */
const KEY_PREFIX = { claude: "sk-ant-api03-", codex: "sk-", cursor: "key_", grok: "xai-" } as const;
const HARNESS_NAMES = { claude: "Claude Code", codex: "Codex", cursor: "Cursor", grok: "Grok Build" } as const;
/** No setup, and checks that pass on this machine: runChecks runs them here, in the job's scratch checkout. */
const DEMO_RECIPE = JSON.stringify({ setup: [], checks: { test: "true", lint: "true" } });

async function until(read: () => Promise<boolean>, what: string, ms = 180_000) {
  const end = Date.now() + ms;
  while (!(await read())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(500);
  }
}

const stageOf = (id: string) => rows(`select stage from jobs where id = '${id}'`);
const hasEvent = async (id: string, type: string) => (await rows(`select count(*) from events where job = '${id}' and type = '${type}'`)) !== "0";

function writeFixture(job: DemoJob) {
  mkdirSync(DEMO_DIR, { recursive: true });
  writeFileSync(`${FIXTURE}.tmp`, demoFixture(job.harness, job.script));
  renameSync(`${FIXTURE}.tmp`, FIXTURE);
}

/** The scratch workspace keeps a checkout it finds, so a job whose workspace exists before its turn starts from this commit. */
async function seedWorkspace(id: string, files: Record<string, string>) {
  const dir = join(env.FACTORY_LOCAL_SANDBOX_ROOT ?? "", "workspace", jobKeyOf(id as never));
  rmSync(dir, { recursive: true, force: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const git = ["-c", "user.name=Dana Reyes", "-c", "user.email=dana@acme.dev", "-C", dir];
  await $`git -C ${dir} init -q -b main && git ${git} add -A && git ${git} commit -q -m ${"checkout: confirm the order before redirecting"}`.quiet();
  return dir;
}

/** Files the job from the Home composer and returns its id once its agent has read the fixture. */
async function fileJob(page: Page, job: DemoJob, { waitForAgent = true, base }: { waitForAgent?: boolean; base?: Record<string, string> } = {}): Promise<string> {
  writeFixture(job);
  await page.goto("/");
  await page.getByRole("textbox", { name: "Task" }).fill(job.title);
  // The repository applies its preset harness and model, so it goes first.
  await repoPill(page, job.repo).click();
  await pickHarness(page, HARNESS_NAMES[job.harness], job.model ?? "Default model");
  const [harness, model] = await composerPreset(page);
  if (harness !== job.harness || (job.model && model === "")) throw new Error(`the composer would post ${harness} ${model} for ${job.title}`);
  const submission = await page.locator('input[name="submissionId"]').inputValue();
  const expected = `dashboard:${uuidOf(submission, job.title)}`;
  if (base) await seedWorkspace(expected, base);
  await page.getByRole("button", { name: "Start job" }).click();
  await page.waitForURL(/\/jobs\/[^/]+$/);
  const id = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1) ?? "");
  if (id !== expected) throw new Error(`expected job ${expected}, the dashboard filed ${id}`);
  if (waitForAgent) await until(() => hasEvent(id, "session.ready"), `${job.title} to start its agent`);
  console.log(`demo-seed: ${job.title} (${job.harness}) ${id}`);
  return id;
}

const served = await serveFakeGitHub(
  Object.fromEntries(DEMO_REPOS.map((repo) => [repo, { installation: 7, files: { "README.md": `# ${repo}\n`, "package.json": `{ "name": "${repo.replace("/", "-")}" }\n`, [RECIPE_PATH]: DEMO_RECIPE } }])),
);
const prs = demoPrs(env, served.github);
const dashboard = await openDashboard("demo-seed", { browser: { viewport: { width: 1440, height: 900 } } });
const { page } = dashboard;
try {
  await page.goto("/repos");
  for (const repo of DEMO_REPOS) {
    await page.getByRole("button", { name: `Add ${repo}` }).click();
    await page.getByRole("status").getByText(`${repo} added.`).waitFor();
  }
  const demo = env.FACTORY_DEMO_REPO;
  if (demo && (await page.getByRole("button", { name: `Disable ${demo}` }).count()) > 0) {
    await page.getByRole("button", { name: `Disable ${demo}` }).click();
    await page.getByRole("status").getByText(`${demo} disabled.`).waitFor();
  }
  for (const repo of TRIAL_REPOS) {
    await page.goto(reposPath(repo));
    const form = page.locator(`form[aria-label="Policy of ${repo}"]`);
    await form.getByRole("combobox", { name: "Autonomy" }).selectOption("trial");
    await form.getByRole("button", { name: `Save policy of ${repo}` }).click();
    await until(async () => (await rows(`select autonomy from repos where full_name = '${repo}'`)) === "trial", `${repo}'s autonomy to save`, 30_000);
  }

  const cdp = await dashboard.context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  await page.goto("/settings/account");
  await page.getByRole("textbox", { name: "Passkey name (optional)" }).fill("MacBook Pro");
  await page.getByRole("button", { name: "Add passkey" }).click();
  await page.getByRole("list", { name: "Passkeys" }).waitFor();

  await page.goto("/settings/harnesses");
  await page.waitForLoadState("networkidle").catch(() => {});
  // Claude Code on an API key reports its own cost; on the server key the model proxy meters it, and locally that is $0.
  for (const harness of ["claude", "codex", "cursor", "grok"] as const) {
    const form = page.locator(`[data-harness="${harness}"]`).locator("form").filter({ has: page.getByRole("textbox", { name: "API key" }) });
    await form.getByRole("textbox", { name: "API key" }).fill(`${KEY_PREFIX[harness]}demo-${crypto.randomUUID()}`);
    await form.getByRole("button", { name: "Save" }).click();
    await page.locator(`[data-harness="${harness}"][data-connected="api_key"]`).waitFor({ timeout: 15_000 });
  }

  const cap = RUNNING.length + 1;
  await page.goto("/settings");
  await page.getByRole("spinbutton", { name: "Max running jobs" }).fill(String(cap));
  await page.getByRole("button", { name: "Save" }).click();
  await until(async () => (await rows("select max_running from settings")) === String(cap), "the running cap to save", 30_000);

  const ended: string[] = [];
  for (const job of ENDING) ended.push(await fileJob(page, job));
  const opened: [(typeof PR_JOBS)[number], string][] = [];
  for (const job of PR_JOBS) opened.push([job, await fileJob(page, job)]);
  for (const id of ended) await until(async () => ["waiting", "failed"].includes(await stageOf(id)), `${id} to end its turn`);
  for (const [job, id] of opened) {
    await until(() => hasEvent(id, "pr.failed"), `${job.title}'s local PR request to settle`);
    await prs.open(job, id);
    console.log(`demo-seed: opened #${job.pr.number} for ${job.title}: ${await prs.advance(id)}`);
  }

  for (const job of RUNNING) await fileJob(page, job);

  const video = join(DEMO_DIR, "hero-video");
  rmSync(video, { recursive: true, force: true });
  const heroDashboard = await openDashboard("demo-seed-hero", { browser: { viewport: { width: 1440, height: 900 }, colorScheme: "light", recordVideo: { dir: video, size: { width: 1440, height: 900 } } } });
  // Keeps the working row at the bottom of the screen while the timeline grows, as a person watching would scroll.
  await heroDashboard.context.addInitScript(`setInterval(() => {
    const working = document.querySelector('ol[aria-label="Activity log"] + [role="status"]');
    if (!working) return;
    const below = working.getBoundingClientRect().bottom - (window.innerHeight - 56);
    if (below <= 4) return;
    let scroller = working.parentElement;
    while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 4 && getComputedStyle(scroller).overflowY !== "visible")) scroller = scroller.parentElement;
    (scroller ?? document.scrollingElement)?.scrollBy({ top: below, behavior: "smooth" });
  }, 400);`);
  const openedAt = Date.now();
  const hero = await fileJob(heroDashboard.page, HERO, { base: HERO_BASE });
  await until(async () => (await rows(`select count(*) from events where job = '${hero}' and payload::text like '%repeat-each=20%'`)) !== "0", "the hero to start its last command", 180_000);
  await Bun.sleep(3_000);
  const videoPath = await heroDashboard.page.video()?.path();
  await heroDashboard.close();
  writeFileSync(join(DEMO_DIR, "hero.json"), `${JSON.stringify({ job: hero, video: videoPath, openedAt })}\n`);

  const workspace = join(env.FACTORY_LOCAL_SANDBOX_ROOT ?? "", "workspace", jobKeyOf(hero as never));
  for (const [path, text] of Object.entries(HERO_FILES)) {
    mkdirSync(dirname(join(workspace, path)), { recursive: true });
    writeFileSync(join(workspace, path), text);
  }

  for (const job of QUEUED) await fileJob(page, job, { waitForAgent: false });

  // The factory reads a green PR as pending until its CI grace has passed, so the PRs settle last.
  const settled = async ([job, id]: (typeof opened)[number]) => {
    if (job.pr.merge) return (await stageOf(id)) === "merged";
    const decided = await rows(`select payload->>'outcome' from events where job = '${id}' and type = 'merge.decided' order by seq desc limit 1`);
    return job.pr.checks === "running" || decided === "would_merge";
  };
  await until(
    async () => {
      for (const pr of opened) if (!(await settled(pr))) console.log(`demo-seed: advanced ${pr[0].title}: ${await prs.advance(pr[1])}`);
      return (await Promise.all(opened.map(settled))).every(Boolean);
    },
    "the PRs to merge or wait for review",
    9 * 60_000,
  );
  console.log(await rows("select stage || ': ' || count(*) from jobs group by stage order by stage"));
} finally {
  await dashboard.close();
  await prs.close();
  await served.stop();
}
