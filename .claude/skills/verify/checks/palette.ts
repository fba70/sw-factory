import { $ } from "bun";
import { join } from "node:path";
import { openDashboard } from "../scripts/drive";

const db = join(import.meta.dir, "../scripts/db.sh");
const rows = async (query: string) => (await $`${db} rows ${query}`.text()).trim();

const dashboard = await openDashboard("palette");
const { page, note, close, evidence } = dashboard;
const failures: string[] = [];
const expect = (ok: boolean, what: string, fact: Record<string, unknown> = {}) => {
  note({ check: what, ok, ...fact });
  if (!ok) failures.push(what);
};

const palette = page.getByRole("dialog", { name: "Command palette" });
const search = palette.getByRole("combobox", { name: "Search pages, jobs and actions" });
const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
const optionLabels = () => palette.getByRole("option").evaluateAll((options) => options.map((option) => option.getAttribute("aria-label") ?? ""));

const SETTLED = `new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  .then(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished)))`;
const DARK = `document.documentElement.classList.contains("dark")`;
const TASK_FOCUSED = `document.activeElement?.getAttribute("name") === "task"`;

/** The dialogs fade in, and the palette sits over a fixed backdrop, so wait for the animations and keep the viewport shot. */
async function capture(step: string) {
  await page.evaluate(SETTLED);
  await dashboard.capture(step);
  await page.screenshot({ path: join(evidence, `${step}.png`) });
}

async function openPalette() {
  await page.keyboard.press("ControlOrMeta+k");
  await search.waitFor();
}

async function closeWithEscape(dialog: typeof palette) {
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
}

try {
  const [id, title] = (await rows("select id, title from jobs order by stage_at desc limit 1")).split("|");
  if (!id || !title) throw new Error("no job to search for: run seed.sh or checks/new-job.ts first");
  note({ job: id, title });

  await page.goto("/activity");
  await page.getByRole("button", { name: "Search" }).waitFor();
  await openPalette();
  const groups = await palette.locator('[data-slot="command-group-label"]').allInnerTexts();
  expect(groups[0] === "Jobs", "with no query the recent jobs lead", { groups });
  expect(groups.includes("Go to") && groups.includes("Actions"), "Go to and Actions are listed", { groups });
  await capture("palette-open");

  const word = title.split(/\s+/).slice(0, 2).join(" ");
  await search.fill(word);
  await palette.getByRole("option", { name: title }).first().waitFor();
  const labels = await optionLabels();
  expect(labels[0]?.startsWith(title) ?? false, "typing part of the title puts that job first", { query: word, labels });
  await capture("palette-filtered");

  await page.keyboard.press("Enter");
  await page.waitForURL((url) => decodeURIComponent(url.pathname) === `/jobs/${id}`);
  await palette.waitFor({ state: "hidden" });
  expect(true, "Enter opens the job page", { url: page.url() });

  await openPalette();
  await search.fill("zzzzqqq");
  expect(await palette.getByText("Nothing matches").isVisible(), "a query with no match says so");
  await closeWithEscape(palette);
  expect(true, "Escape closes the palette");

  await page.locator("body").click({ position: { x: 600, y: 5 } });
  await page.keyboard.press("?");
  await sheet.waitFor();
  const sheetText = await sheet.innerText();
  expect(sheetText.includes("Search and run commands") && sheetText.includes("Collapse or expand the sidebar"), "? opens the shortcut sheet");
  await capture("shortcut-sheet");
  await closeWithEscape(sheet);

  await openPalette();
  await search.fill("new job");
  await palette.getByRole("option", { name: "New job" }).waitFor();
  await page.keyboard.press("Enter");
  await page.waitForURL((url) => url.pathname === "/");
  const task = page.getByRole("textbox", { name: "Task" });
  await task.waitFor();
  await page.waitForFunction(TASK_FOCUSED, undefined, { timeout: 5000 }).catch(() => {});
  expect((await page.evaluate(TASK_FOCUSED)) === true, "New job lands on home with the task box focused");

  await task.press("Shift+Slash");
  expect(!(await sheet.isVisible()) && (await task.inputValue()) === "?", "? typed into the task box stays text");
  await task.press("ControlOrMeta+k");
  await search.waitFor();
  expect(true, "ControlOrMeta+K opens the palette from inside the task box");
  await closeWithEscape(palette);
  await task.fill("");

  await page.getByRole("complementary", { name: "Sidebar" }).getByRole("button", { name: "Search" }).click();
  await search.waitFor();
  expect(true, "the sidebar Search button opens the palette");
  await search.fill("dark mode");
  await page.keyboard.press("Enter");
  await page.waitForFunction(DARK);
  expect(true, "the Dark mode action switches the theme");
  await capture("dark-home");
  await openPalette();
  await capture("dark-palette");
  await search.fill("light mode");
  await page.keyboard.press("Enter");
  await page.waitForFunction(`!${DARK}`);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/inbox");
  await openPalette();
  await capture("mobile-palette");
  await closeWithEscape(palette);
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Search" }).click();
  await search.waitFor();
  expect(true, "the Search button in the mobile navigation opens the palette");
  await closeWithEscape(palette);
  await openPalette();
  await search.fill("dark mode");
  await page.keyboard.press("Enter");
  await page.waitForFunction(DARK);
  await palette.waitFor({ state: "hidden" });
  await page.keyboard.press("?");
  await sheet.waitFor();
  await capture("mobile-sheet");
} catch (error) {
  failures.push(String(error));
  await capture("failure").catch(() => {});
} finally {
  await close();
}

console.log(`evidence in ${evidence}`);
if (failures.length > 0) {
  console.error(`palette: FAILED\n${failures.map((f) => `- ${f}`).join("\n")}`);
  process.exit(1);
}
console.log("palette: ok");
