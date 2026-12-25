import { rebuildCheck, rows } from "../scripts/db";
import { openDashboard } from "../scripts/drive";

const TURN_BUDGET_MS = 600_000;
const task = `verify spend-page ${new Date().toISOString()}`;

function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

const dashboard = await openDashboard("spend-page");
const { page, note, capture } = dashboard;
try {
  await page.goto("/");
  await page.getByRole("textbox", { name: "Task" }).fill(task);
  await page.getByRole("button", { name: "Start job" }).click();
  await page.waitForURL(/\/jobs\/[^/]+$/);
  const job = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1) ?? "");
  await page.getByRole("list", { name: "Activity log" }).getByText(/Turn 1 ended/).waitFor({ timeout: TURN_BUDGET_MS });

  await page.getByRole("complementary", { name: "Sidebar" }).getByRole("link", { name: "Spend" }).click();
  await page.waitForURL(/\/spend$/);
  const totals = page.getByRole("region", { name: "Totals" });
  await totals.waitFor();
  await capture("01-spend", "main");
  const totalsText = (await totals.innerText()).replace(/\s+/g, " ");
  const turns = Number(/Turns (\d+)/.exec(totalsText)?.[1]);
  const stored = Number((await rows("select (select count(*) from turns where started_at is not null and ended_at >= now() - interval '30 days') + (select count(*) from pruned_turns where started_at is not null and ended_at >= now() - interval '30 days')")));
  note({ step: "totals", job, totalsText, turns, stored });
  assert(turns === stored && turns > 0, `the Turns total counts every turn that ran and ended in the last 30 days: ${turns} vs ${stored}`);
  assert(/Model spend \$\d+\.\d+/.test(totalsText), `the total shows the model spend: ${totalsText}`);
  assert(/Compute estimate (~\$\d+\.\d+|<\$0\.01)/.test(totalsText), `the total shows the compute estimate: ${totalsText}`);
  const estimateTitle = await totals.locator('xpath=.//dt[normalize-space()="Compute estimate"]/following-sibling::dd[1]//*[@title]').getAttribute("title");
  assert(estimateTitle?.startsWith("Up to $"), `the compute total says how it is estimated: ${estimateTitle}`);

  const notMetered = Number(await rows("select count(*) from turns where started_at is not null and ended_at is not null and cost_usd is null"));
  const agentRow = (await page.getByRole("table", { name: "By harness" }).getByRole("row", { name: /^Claude Code/ }).innerText()).replace(/\s+/g, " ");
  note({ step: "By harness", agentRow });
  assert(new RegExp(`${turns} ${notMetered}$`).test(agentRow), `By harness gives Claude Code every turn, and ${notMetered} not metered, each ended before the agent reported a cost: ${agentRow}`);
  const modelRows = (await page.getByRole("table", { name: "By model" }).getByRole("row", { name: /^Claude Code · / }).allInnerTexts()).map((row) => row.replace(/\s+/g, " "));
  const modelTurns = modelRows.map((row) => Number(/(\d+) (\d+)$/.exec(row)?.[1]));
  note({ step: "By model", modelRows });
  assert(modelRows.some((row) => row.startsWith("Claude Code · Default")), `By model lists the default model: ${modelRows.join(" | ")}`);
  assert(modelTurns.reduce((sum, n) => sum + n, 0) === turns && modelRows.reduce((sum, row) => sum + Number(/(\d+)$/.exec(row)?.[1]), 0) === notMetered, `By model splits every turn across the Claude Code models, ${notMetered} not metered: ${modelRows.join(" | ")}`);
  const sorted = await page.getByRole("table", { name: "By harness" }).getByRole("columnheader", { name: "Spend", exact: true }).getAttribute("aria-sort");
  note({ step: "default sort", sorted });
  assert(sorted === "descending", `the default sort column says so before any click: ${sorted}`);
  const repo = (await rows(`select repo from jobs where id = '${job}'`));
  const repoRow = (await page.getByRole("table", { name: "By repository" }).getByRole("row", { name: new RegExp(`^${repo}`) }).innerText()).replace(/\s+/g, " ");
  note({ step: "By repository", repoRow });
  assert(repoRow.startsWith(repo), `By repository names the job's repository: ${repoRow}`);

  await page.setViewportSize({ width: 320, height: 800 });
  const overflow = Number(await page.evaluate("document.documentElement.scrollWidth - window.innerWidth"));
  await capture("01b-spend-320", "main");
  note({ step: "320 wide", overflow });
  assert(overflow <= 0, `the spend page does not scroll sideways at 320: ${overflow}px too wide`);
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.getByRole("navigation", { name: "Period" }).getByRole("button", { name: "Custom" }).click();
  await page.getByLabel("From", { exact: true }).fill("2020-01-31");
  await page.getByLabel("To", { exact: true }).fill("2020-01-01");
  await page.getByRole("button", { name: "Apply" }).click();
  await page.waitForURL(/period=custom/);
  await page.getByText("Nothing ran in this period").first().waitFor();
  await capture("02-empty-range", "main");
  const emptyPanes = await page.getByText("Nothing ran in this period").count();
  const tables = await page.getByRole("table", { name: /^By / }).count();
  note({ step: "empty range shows one empty state", emptyPanes, tables });
  assert(emptyPanes === 1 && tables === 0, `an empty period says so once and hides the breakdowns: ${emptyPanes} empty states, ${tables} tables`);
  const emptyTotals = (await page.getByRole("region", { name: "Totals" }).innerText()).replace(/\s+/g, " ");
  note({ step: "custom range before any job", url: page.url(), emptyTotals });
  assert(/Turns 0/.test(emptyTotals) && emptyTotals.includes("Model spend $0.00") && !emptyTotals.includes("unpriced"), `a range before any job costs $0.00 and calls nothing unpriced: ${emptyTotals}`);
  const range = await page.getByRole("main").locator("header p").first().innerText();
  note({ step: "custom range header", range });
  assert(range.includes("Jan 1 – 31, 2020 (UTC days)"), `the header names the custom range's UTC days, both included, whatever the browser's zone: ${range}`);

  await page.goto("/spend?period=month");
  await totals.waitFor();
  const monthTurns = Number(/Turns (\d+)/.exec((await totals.innerText()).replace(/\s+/g, " "))?.[1]);
  const monthStored = Number((await rows("select (select count(*) from turns where started_at is not null and ended_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC') + (select count(*) from pruned_turns where started_at is not null and ended_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC')")));
  note({ step: "this month", monthTurns, monthStored });
  assert(monthTurns === monthStored, `This month counts the turns since the first of the month: ${monthTurns} vs ${monthStored}`);

  await page.getByRole("navigation", { name: "Period" }).getByRole("link", { name: "90d" }).click();
  await page.waitForURL(/period=90d/);
  await page.getByRole("main").getByText(/^Model spend and the compute estimate, from /).waitFor();
  const ninetyTurns = Number(/Turns (\d+)/.exec((await totals.innerText()).replace(/\s+/g, " "))?.[1]);
  const ninetyStored = Number((await rows("select (select count(*) from turns where started_at is not null and ended_at >= now() - interval '90 days') + (select count(*) from pruned_turns where started_at is not null and ended_at >= now() - interval '90 days')")));
  note({ step: "last 90 days", ninetyTurns, ninetyStored });
  assert(ninetyTurns === ninetyStored, `Last 90 days counts the turns of the last 90 days: ${ninetyTurns} vs ${ninetyStored}`);

  const chart = page.getByRole("region", { name: "Spend over time" }).getByRole("application");
  const box = await chart.boundingBox();
  assert(box, "the spend chart is on the page");
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2);
  await page.getByRole("region", { name: "Spend over time" }).getByText(/^[A-Z][a-z]{2} \d{1,2}, UTC$/).waitFor();
  const scrubbed = (await page.getByRole("region", { name: "Spend over time" }).innerText()).replace(/\s+/g, " ");
  await capture("03-scrub", "main");
  note({ step: "chart scrub", scrubbed });
  assert(/Turns \d+/.test(scrubbed) && /Compute estimate (~\$\d+\.\d+|<\$0\.01|\$0\.00)/.test(scrubbed), `the pointer on the chart shows that bucket's values: ${scrubbed}`);

  const rebuild = rebuildCheck();
  note({ step: "rebuild-check", exitCode: rebuild.exitCode });
  assert(rebuild.exitCode === 0, `projections equal a replay:\n${rebuild.output}`);
  console.log(JSON.stringify({ ok: true, job, evidence: dashboard.evidence }));
} finally {
  await dashboard.close();
}
