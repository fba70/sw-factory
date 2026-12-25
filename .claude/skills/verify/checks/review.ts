import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { jobText, repeatedVersions, rows } from "../scripts/db";
import { openDashboard } from "../scripts/drive";
import { needsPipeline, runEnv } from "../scripts/run";

needsPipeline("review");

const task = `verify review ${new Date().toISOString()}`;
const check = (ok: boolean, what: string) => {
  if (!ok) throw new Error(what);
};

async function until<T>(read: () => Promise<T | null>, what: string, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== null) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(500);
  }
}

const dashboard = await openDashboard("review");
const { page, note } = dashboard;
const capture = async (step: string, scope: string) => {
  await page.waitForTimeout(400);
  return dashboard.capture(step, scope);
};
try {
  await page.goto("/");
  await page.getByRole("textbox", { name: "Task" }).fill(task);
  await page.getByRole("button", { name: "Start job" }).click();
  await page.waitForURL(/\/jobs\/[^/]+$/);
  const job = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1) ?? "");
  await page.getByRole("list", { name: "Activity log" }).getByText("Turn 1 started").waitFor({ timeout: 300_000 });

  const inSandbox = await until(async () => (await rows(`select workspace_path from attempts where job = '${job}' and workspace_path is not null`)) || null, "the attempt's workspace");
  const root = runEnv().FACTORY_LOCAL_SANDBOX_ROOT ?? "";
  const workspace = inSandbox.replace(/^\/workspace/, join(root, "workspace"));
  const tracked = execFileSync("git", ["-C", workspace, "ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean);
  writeFileSync(join(workspace, "hello.txt"), "hi\n");
  mkdirSync(join(workspace, "src"), { recursive: true });
  writeFileSync(join(workspace, "src/retry.ts"), "export const policy = {\n  attempts: 5,\n  backoffMs: 250,\n};\n");
  const edited = tracked.find((path) => /\.(md|txt|ts|json)$/.test(path) && existsSync(join(workspace, path)));
  if (edited) {
    const lines = readFileSync(join(workspace, edited), "utf8").split("\n");
    lines[0] = `${lines[0]} (reviewed)`;
    writeFileSync(join(workspace, edited), lines.join("\n"));
  }
  note({ step: "agent edits stood in for", job, workspace, edited: edited ?? null });

  await page.goto(`/jobs/${encodeURIComponent(job)}?tab=diff`);
  const files = page.getByRole("navigation", { name: "Changed files" });
  await files.waitFor({ timeout: 60_000 });
  const hello = page.getByRole("region", { name: "hello.txt" });
  await hello.waitFor();
  const diffTab = page.getByRole("tabpanel", { name: "Diff" });
  check(await diffTab.getByText(/^0 of \d+ viewed$/).isVisible(), "the viewed count starts at 0");
  await capture("01-review-light", "main");
  await page.emulateMedia({ colorScheme: "dark" });
  await capture("02-review-dark", "main");
  await page.emulateMedia({ colorScheme: "light" });

  await hello.getByText("Viewed").click();
  await diffTab.getByText(/^1 of \d+ viewed$/).waitFor();
  check((await hello.getByRole("button", { name: "Expand hello.txt" }).getAttribute("aria-expanded")) === "false", "Viewed folds the file");
  await hello.getByText("Viewed").click();
  note({ step: "viewed folds and unfolds", ok: true });

  const retry = page.getByRole("region", { name: "src/retry.ts" });
  await retry.getByRole("button", { name: "Comment on line 2" }).click();
  await page.getByRole("textbox", { name: "Comment" }).fill("Keep three attempts.");
  await page.getByRole("button", { name: "Add comment" }).click();
  await retry.getByText("Keep three attempts.").waitFor();
  await hello.getByRole("button", { name: "Comment on line 1" }).focus();
  await page.keyboard.press("c");
  await page.getByRole("textbox", { name: "Comment" }).fill("Say hello, not hi.");
  await page.keyboard.press("Meta+Enter");
  await hello.getByText("Say hello, not hi.").waitFor();
  await page.reload();
  await page.getByRole("region", { name: "hello.txt" }).getByText("Say hello, not hi.").waitFor({ timeout: 60_000 });
  note({ step: "two drafts survive a reload", ok: true });

  const treeRows = files.getByRole("button");
  const current = () => treeRows.evaluateAll((buttons) => buttons.findIndex((b) => b.getAttribute("aria-current") === "true"));
  const last = (await treeRows.count()) - 1;
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  for (let i = 0; i < last; i++) await page.keyboard.press("j");
  await page.waitForTimeout(1500);
  check((await current()) === last, `J to the last file keeps it active after the smooth scroll settles, though it cannot reach the top: ${await current()}`);
  note({ step: "a jump's own scroll keeps the file it chose", ok: true });

  await page.keyboard.press("s");
  await capture("03-split-with-drafts", "main");
  await page.keyboard.press("s");

  await page.getByRole("button", { name: /^Review/ }).click();
  const form = page.getByRole("form", { name: "Finish your review" });
  await form.waitFor();
  await form.getByRole("textbox", { name: "Review summary" }).fill("Close. Two small fixes.");
  await capture("04-review-panel", "body");
  const text = await form.locator('input[name="text"]').inputValue();
  check(text.startsWith("Close. Two small fixes.\n\nComments on the diff:\n\n"), `the message leads with the summary: ${text}`);
  check(text.includes("src/retry.ts:2\n> attempts: 5,\nKeep three attempts.") && text.includes("hello.txt:1\n> hi\nSay hello, not hi."), `each comment is path:line, the quoted line and the comment: ${text}`);
  await form.getByRole("button", { name: "Request changes" }).click();
  await page.getByText("Sent to the agent").waitFor();
  await capture("05-sent", "main");

  const stored = await until(async () => (await rows(`select payload->>'text' from events where job = '${job}' and type = 'control.requested'`)) || null, "control.requested");
  check(stored === text, `control.requested holds the composed text, with the CRLF a form posts turned back into LF:\n${stored}`);
  const delivered = await until(async () => (await rows(`select count(*) from events where job = '${job}' and type in ('control.delivered', 'control.received')`)) === "2" || null, "control.delivered and control.received", 120_000);
  note({ step: "request changes is one steer", ok: delivered, text });
  check((await page.getByRole("region", { name: "hello.txt" }).getByText("Say hello, not hi.").count()) === 0, "sending clears the drafts");

  writeFileSync(join(dashboard.evidence, "db-job.txt"), await jobText(job));
  check(await repeatedVersions(job) === "", "no stream version repeats");
  console.log(JSON.stringify({ ok: true, job, evidence: dashboard.evidence }));
} finally {
  await dashboard.close();
}
