import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { jobText, repeatedVersions, rows } from "../scripts/db";
import { openDashboard } from "../scripts/drive";
import { OWNER_EMAIL } from "../scripts/people";
import { needsPipeline } from "../scripts/run";

needsPipeline("takeover");

const TURN_BUDGET_MS = 600_000;
const task = `verify takeover ${new Date().toISOString()}`;
const lines = async (query: string) => (await rows(query)).split("\n").filter(Boolean);

const dashboard = await openDashboard("takeover");
const { page, note, capture } = dashboard;
const timeline = page.getByRole("list", { name: "Activity log" });
const driver = page.getByRole("region", { name: "Driver" });
const inbox = page.getByRole("region", { name: "Inbox items" });
const item = inbox.getByRole("listitem").filter({ hasText: task });
const question = inbox.getByRole("article", { name: task }).getByRole("region", { name: "Question" });
try {
  await page.goto("/");
  await page.getByRole("textbox", { name: "Task" }).fill(task);
  await page.getByRole("button", { name: "Start job" }).click();
  await page.waitForURL(/\/jobs\/[^/]+$/);
  const jobUrl = page.url();
  const job = decodeURIComponent(new URL(jobUrl).pathname.split("/").at(-1) ?? "");
  note({ step: "filed", job });

  await page.goto("/inbox");
  await item.getByRole("button", { name: "Details for" }).click({ timeout: TURN_BUDGET_MS });
  await question.waitFor();
  note({ step: "turn 1 ended in a question", question: await question.getByRole("paragraph").first().innerText() });
  await capture("01-inbox-question", "main");

  await page.goto(jobUrl);
  await driver.getByRole("button", { name: "Take over" }).click();
  await driver.getByText("Taken over by you.").waitFor();
  note({ step: "taken over", driver: (await lines(`select driver from jobs where id = '${job}'`))[0] });

  await page.getByRole("tab", { name: "Command" }).click();
  // The tab leads with the job's next action (here the open question), so the command box is the Command region inside it.
  const panel = page.getByRole("tabpanel", { name: "Command" }).getByRole("region", { name: "Command" });
  await panel.getByRole("textbox").fill("git log --oneline -1 && echo verify-command-ran");
  await panel.getByRole("button", { name: "Run" }).click();
  await panel.getByRole("list", { name: "Commands of this attempt" }).getByText("Exit 0").waitFor({ timeout: 120_000 });
  await panel.getByText(/verify-command-ran/).last().waitFor();
  await capture("02-command", "main");
  const ended = await lines(`select payload->>'outcome' from events where job = '${job}' and type = 'command.ended'`);
  note({ step: "command ran", outcomes: ended });
  if (!ended.includes("ok")) throw new Error(`command.ended outcomes: ${ended.join(", ")}`);

  await driver.getByRole("button", { name: "Hand back" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Hand back" }).click();
  await driver.getByRole("button", { name: "Take over" }).waitFor();
  note({ step: "handed back" });

  await page.goto("/inbox");
  await item.getByRole("button", { name: "Details for" }).click();
  await question.getByRole("textbox", { name: "Your answer" }).fill("Continue as before.");
  await inbox.getByRole("button", { name: "Send answer" }).click();
  await page.goto(jobUrl);
  await timeline.getByText("Turn 2 started").waitFor({ timeout: 60_000 });
  await timeline.getByText(/Resumed session/).waitFor({ timeout: 60_000 });
  note({ step: "answer resumed the session in turn 2" });

  await page.getByRole("region", { name: "Controls" }).getByRole("button", { name: "Interrupt" }).click();
  await timeline.getByText(/Turn 2 ended: interrupted/).waitFor({ timeout: 120_000 });
  await capture("03-interrupted", "main");
  note({ step: "interrupt ended turn 2" });

  await page.getByRole("button", { name: "Stop job" }).click();
  await page.getByRole("alertdialog", { name: "Stop this job?" }).getByRole("button", { name: "Stop job" }).click();
  await page.getByRole("region", { name: "Retry job" }).waitFor({ timeout: 60_000 });
  const stage = (await lines(`select stage from jobs where id = '${job}'`))[0];
  note({ step: "stopped", stage });
  if (stage !== "failed") throw new Error(`stage after stop is ${stage}`);

  await page.goto("/activity");
  const activity = (await page.getByRole("list", { name: "Activity" }).innerText()).split("\n").filter((line) => line.startsWith(`${OWNER_EMAIL} `));
  note({ step: "activity", entries: activity });
  await capture("04-activity", "main");

  const repeats = await repeatedVersions(job);
  if (repeats !== "") throw new Error(`stream versions repeat for ${job}:\n${repeats}`);
  writeFileSync(join(dashboard.evidence, "db-job.txt"), await jobText(job));
  console.log(JSON.stringify({ ok: true, job, evidence: dashboard.evidence }));
} finally {
  await dashboard.close();
}
