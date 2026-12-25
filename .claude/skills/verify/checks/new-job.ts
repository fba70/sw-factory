import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { jobText, repeatedVersions, rows } from "../scripts/db";
import { openDashboard } from "../scripts/drive";
import { needsPipeline } from "../scripts/run";

needsPipeline("new-job");

const TURN_BUDGET_MS = 600_000;
const task = `verify new-job ${new Date().toISOString()}`;

const dashboard = await openDashboard("new-job");
const { page, note, capture } = dashboard;
try {
  await page.goto("/");
  await page.getByRole("textbox", { name: "Task" }).fill(task);
  await capture("01-form-filled", "main");
  const submittedAt = Date.now();
  await page.getByRole("button", { name: "Start job" }).click();
  await page.waitForURL(/\/jobs\/[^/]+$/);
  const job = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1) ?? "");
  note({ step: "submit", job, msToJobPage: Date.now() - submittedAt });

  await page.getByRole("heading", { level: 1, name: task }).waitFor();
  await page.getByRole("list", { name: "Activity log" }).getByText("Turn 1 started").waitFor({ timeout: 30_000 });
  await capture("02-turn-started", "main");

  await page.reload();
  await page.getByRole("list", { name: "Activity log" }).getByText("Turn 1 started").waitFor();
  note({ step: "reload mid-turn", timelineRows: await page.getByRole("list", { name: "Activity log" }).getByRole("listitem").count() });

  await page.getByRole("list", { name: "Activity log" }).getByText(/Turn 1 ended/).waitFor({ timeout: TURN_BUDGET_MS });
  const timelineRows = await page.getByRole("list", { name: "Activity log" }).getByRole("listitem").count();
  await capture("03-turn-ended", "main");
  note({ step: "turn ended", timelineRows });

  const events = (await rows(`select count(*) from events where job = '${job}'`));
  const repeats = await repeatedVersions(job);
  note({ step: "database", events: Number(events), repeatedStreamVersions: repeats === "" ? 0 : repeats.split("\n").length });
  writeFileSync(join(dashboard.evidence, "db-job.txt"), await jobText(job));
  if (repeats !== "") throw new Error(`stream versions repeat for ${job}:\n${repeats}`);

  await page.goto("/");
  const needsYou = page.getByRole("link", { name: /^\d+ needs? you$/ });
  await needsYou.waitFor();
  await capture("04-home-needs-you");
  const waiting = Number(await needsYou.getAttribute("data-needs-you"));
  if (!(waiting >= 1)) throw new Error(`Home's Inbox link counts ${waiting} waiting items after the turn ended at a question`);
  await needsYou.click();
  await page.waitForURL(/\/inbox$/);
  await page.getByRole("region", { name: "Inbox items" }).getByRole("listitem").filter({ hasText: task }).waitFor();
  await capture("05-inbox-item", "main");
  note({ step: "Home links to the Inbox, which lists the waiting job", waiting });
  console.log(JSON.stringify({ ok: true, job, evidence: dashboard.evidence }));
} finally {
  await dashboard.close();
}
