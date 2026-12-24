import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, fn, test } from "@factory/testing/test";

GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act, cleanup, render, waitFor, within } = await import("@testing-library/react");
const { actionItems, goToItems, jobItems } = await import("./items");
const { PaletteLayers } = await import("./palette");
const { boardCard } = await import("./test-cards");

afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const sources = {
  pages: goToItems("owner", true),
  jobs: jobItems([boardCard({ n: 1, title: "Rename MAX_ITEMS", stage: "merged", minutesAgo: 90 }), boardCard({ n: 2, title: "Fix the login redirect", stage: "pr", minutesAgo: 5 })]),
  actions: actionItems({ dark: false, collapsed: false }),
};

function mount() {
  const navigate = fn();
  const act = fn();
  render(
    <PaletteLayers sources={sources} navigate={navigate} act={act}>
      <textarea aria-label="Task" />
    </PaletteLayers>,
  );
  return { navigate, act };
}

const screen = () => within(document.body);
const press = (key: string, target: EventTarget, init: KeyboardEventInit = {}) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  });
const palette = () => screen().queryByRole("dialog", { name: "Command palette" });
const sheet = () => screen().queryByRole("dialog", { name: "Keyboard shortcuts" });
const search = () => screen().getByRole("combobox", { name: "Search pages, jobs and actions" });
const optionNames = () => screen().getAllByRole("option").map((option) => option.getAttribute("aria-label"));

async function type(text: string) {
  const input = search() as HTMLInputElement;
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setValue?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("⌘K opens the palette, typing filters, Enter opens the job, and Escape closes", async () => {
  const { navigate } = mount();
  expect(palette()).toBeNull();

  await press("k", document.body, { ctrlKey: true });
  await waitFor(() => expect(palette()).not.toBeNull());
  expect(optionNames()[0]).toBe("Fix the login redirect, d-job2, PR · CI");

  await type("max");
  await waitFor(() => expect(optionNames()).toEqual(["Rename MAX_ITEMS, d-job1, Merged"]));

  await press("Enter", search());
  expect(navigate).toHaveBeenCalledWith("/jobs/dashboard%3A00000000-0000-4000-8000-000000000001");
  await waitFor(() => expect(palette()).toBeNull());

  await press("k", document.body, { ctrlKey: true });
  await waitFor(() => expect(palette()).not.toBeNull());
  await press("Escape", search());
  await waitFor(() => expect(palette()).toBeNull());
});

test("arrow keys move the highlight before Enter runs an action", async () => {
  const { act: run, navigate } = mount();
  await press("k", document.body, { ctrlKey: true });
  await waitFor(() => expect(palette()).not.toBeNull());
  await type("dark mode");
  await waitFor(() => expect(optionNames()[0]).toBe("Dark mode"));
  await press("Enter", search());
  expect(run).toHaveBeenCalledWith("toggle-theme");
  expect(navigate).not.toHaveBeenCalled();
});

test("⌘K opens from inside a textarea, but ? there is typed, not a shortcut", async () => {
  mount();
  const task = screen().getByRole("textbox", { name: "Task" });
  await press("?", task, { shiftKey: true });
  expect(sheet()).toBeNull();

  await press("k", task, { ctrlKey: true });
  await waitFor(() => expect(palette()).not.toBeNull());
});

test("? outside a field opens the shortcut sheet, which lists the palette chord", async () => {
  mount();
  await press("?", document.body, { shiftKey: true });
  await waitFor(() => expect(sheet()).not.toBeNull());
  expect(within(sheet()!).getByText("Search and run commands")).toBeTruthy();
  expect(within(sheet()!).getByRole("img", { name: /^(Command|Control) K$/ })).toBeTruthy();
});

test("keys pressed inside another dialog or menu are left to it", async () => {
  mount();
  const menu = document.createElement("div");
  menu.setAttribute("role", "menu");
  const item = document.createElement("button");
  menu.append(item);
  document.body.append(menu);
  await press("k", item, { ctrlKey: true });
  await press("?", item, { shiftKey: true });
  expect(palette()).toBeNull();
  expect(sheet()).toBeNull();
  menu.remove();
});
