import { openDashboard } from "../scripts/drive";
import { needsPipeline } from "../scripts/run";

needsPipeline("working-loader");

const task = `verify working-loader ${new Date().toISOString()}`;

const dashboard = await openDashboard("working-loader");
const { page, note, capture } = dashboard;
try {
  await page.goto("/");
  await page.getByRole("textbox", { name: "Task" }).fill(task);
  await page.getByRole("button", { name: "Start job" }).click();
  await page.waitForURL(/\/jobs\/[^/]+$/);
  const job = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1) ?? "");

  const region = page.locator('ol[aria-label="Activity log"] + [role="status"]');
  const clock = region.locator("[data-tick]");
  await region.getByText("Agent working").waitFor({ timeout: 60_000 });
  await capture("01-agent-working", "main");

  const sample = async () => {
    const frames = new Set<string>();
    for (let i = 0; i < 12; i++) {
      frames.add((await clock.textContent()) ?? "");
      await page.waitForTimeout(200);
    }
    return frames.size;
  };
  // The page opens at the top and follows the tail only for a reader who scrolled there, so go to the working header first.
  await region.scrollIntoViewIfNeeded();
  const visibleFrames = await sample();
  if (visibleFrames < 2) throw new Error(`the clock did not tick on screen (${visibleFrames} distinct frame)`);

  await page.getByRole("tab", { name: "Command" }).click();
  await page.waitForTimeout(200);
  const hiddenFrames = await sample();
  if (hiddenFrames !== 1) throw new Error(`the clock kept ticking in the hidden timeline panel (${hiddenFrames} distinct frames)`);
  await page.getByRole("tab", { name: "Timeline" }).click();
  note({ step: "clock ticks only on screen", visibleFrames, hiddenFrames });

  await page.getByRole("button", { name: "Stop job" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Stop job" }).click();
  await page.waitForFunction((el) => el?.textContent === "", await region.elementHandle(), { timeout: 30_000 });
  await capture("02-stop-pending", "main");
  if ((await region.count()) !== 1) throw new Error("the live region left the page when the loader went away");
  note({ step: "a pending stop empties the persistent live region", job });
  console.log(JSON.stringify({ ok: true, job, evidence: dashboard.evidence }));
} finally {
  await dashboard.close();
}
