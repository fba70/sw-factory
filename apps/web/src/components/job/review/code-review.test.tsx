import { ActorId, jobActions } from "@factory/core";
import type { DiffView } from "@factory/driver/lens";
import { describe, expect, test } from "@factory/testing/test";
import { MotionGlobalConfig } from "motion/react";
import { MeProvider } from "@/components/me";
import { actsOf, EMPTY_VIEW, type JobView } from "../../../live/timeline";
import { DiffTab } from "../diff";
import { lensDom } from "../test-dom";
import { JUMP_QUIET_MS } from "./code-review";
import { composeReview, type Draft } from "./message";
import { reviewOfferOf } from "./offer";
import { ReviewForm } from "./review-panel";
import { draftsKey } from "./stored";

const JOB = "dashboard:00000000-0000-4000-8000-000000000002";
const BASE = "b".repeat(40);

const DIFF: DiffView = {
  base: BASE,
  omitted: 0,
  truncated: false,
  files: [
    {
      path: "src/retry.ts",
      status: "modified",
      binary: false,
      additions: 1,
      deletions: 1,
      hunks: [{ header: "@@ -1,3 +1,3 @@", lines: [{ kind: "ctx", text: "export const policy = {" }, { kind: "del", text: "  attempts: 3," }, { kind: "add", text: "  attempts: 5," }, { kind: "ctx", text: "};" }] }],
      notices: [],
    },
    { path: "hello.txt", status: "added", binary: false, additions: 1, deletions: 0, hunks: [{ header: "@@ -0,0 +1 @@", lines: [{ kind: "add", text: "hi" }] }], notices: [] },
  ],
};

MotionGlobalConfig.skipAnimations = true;
lensDom(() => ({ attempt: 1, ok: true, takenAt: "2026-12-01T10:00:00.000Z", value: DIFF }));

const { act, fireEvent, render, within } = await import("@testing-library/react");
const screen = () => within(document.body);
const settle = () => act(async () => {});
const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

async function open(view: JobView = EMPTY_VIEW) {
  const rendered = render(
    <MeProvider me={{ actor: ActorId.parse("user:me"), role: "owner" }}>
      <DiffTab job={JOB} view={view} />
    </MeProvider>,
  );
  await settle();
  return rendered;
}

const tree = () => screen().getByRole("navigation", { name: "Changed files" });
const section = (path: string) => screen().getByRole("region", { name: path });
const press = async (key: string) => {
  fireEvent.keyDown(document.body, { key });
  await settle();
};

describe("the review", () => {
  test("the tree groups files by folder with status and size, and Viewed folds a file and fills the count", async () => {
    window.localStorage.clear();
    await open();
    const rows = within(tree()).getAllByRole("button");
    expect(rows.map((row) => row.textContent)).toEqual(["retry.ts+1−1", "hello.txt+1"]);
    expect(within(tree()).getByText("src")).toBeTruthy();
    expect(within(tree()).getByLabelText("added")).toBeTruthy();
    expect(screen().getByText("0 of 2 viewed")).toBeTruthy();

    fireEvent.click(within(section("hello.txt")).getByRole("checkbox"));
    await settle();
    expect(screen().getByText("1 of 2 viewed")).toBeTruthy();
    expect(within(section("hello.txt")).getByRole("button", { name: "Expand hello.txt" }).getAttribute("aria-expanded")).toBe("false");
    expect(within(tree()).getByLabelText("Viewed")).toBeTruthy();
    expect(within(section("src/retry.ts")).getByRole("button", { name: "Collapse src/retry.ts" })).toBeTruthy();

    fireEvent.click(within(section("hello.txt")).getByRole("checkbox"));
    await settle();
    expect(screen().getByText("0 of 2 viewed")).toBeTruthy();
    expect(within(section("hello.txt")).getByRole("button", { name: "Collapse hello.txt" })).toBeTruthy();
  });

  test("J and K move between files and V marks the current one viewed; keys typed in a field do nothing", async () => {
    window.localStorage.clear();
    await open();
    expect(section("src/retry.ts").dataset.active).toBe("true");
    await press("j");
    expect(section("hello.txt").dataset.active).toBe("true");
    expect(within(tree()).getByRole("button", { name: /hello\.txt/ }).getAttribute("aria-current")).toBe("true");
    await press("v");
    expect(screen().getByText("1 of 2 viewed")).toBeTruthy();
    await press("k");
    expect(section("src/retry.ts").dataset.active).toBe("true");

    fireEvent.click(within(section("src/retry.ts")).getByRole("button", { name: "Comment on line 2" }));
    await settle();
    const box = screen().getByRole("textbox", { name: "Comment" });
    fireEvent.keyDown(box, { key: "v" });
    await settle();
    expect(screen().getByText("1 of 2 viewed"), "a V typed into the comment is text, not a shortcut").toBeTruthy();
  });

  test("a jump holds the active file through its own scroll, and scrolling picks again once the window is quiet", async () => {
    window.localStorage.clear();
    await open();
    await press("j");
    await press("k");
    for (let i = 0; i < 4; i++) {
      fireEvent.scroll(window);
      await wait(JUMP_QUIET_MS / 2);
    }
    expect(section("src/retry.ts").dataset.active, "every section top reads 0 here, so a scroll-driven pick would land on the last file").toBe("true");
    await wait(JUMP_QUIET_MS + 50);
    fireEvent.scroll(window);
    await wait(50);
    expect(section("hello.txt").dataset.active, "after the jump settles, scrolling picks the active file again").toBe("true");
  });

  test("when the hold ends, a jumped-to file still on screen keeps the highlight, and one scrolled away gives it up", async () => {
    window.localStorage.clear();
    await open();
    await press("j");
    await press("k");
    const jumped = section("src/retry.ts");
    jumped.getBoundingClientRect = () => ({ top: 400, bottom: 520, left: 0, right: 0, width: 0, height: 120, x: 0, y: 400, toJSON: () => ({}) });
    await wait(JUMP_QUIET_MS + 50);
    expect(jumped.dataset.active, "a short file that cannot reach the top stays active").toBe("true");

    await press("j");
    await press("k");
    jumped.getBoundingClientRect = () => ({ top: -900, bottom: -700, left: 0, right: 0, width: 0, height: 200, x: 0, y: -900, toJSON: () => ({}) });
    await wait(JUMP_QUIET_MS + 50);
    expect(section("hello.txt").dataset.active, "a file scrolled off screen during the hold hands the highlight to the file at the top").toBe("true");
  });

  test("a second jump restarts the hold, so the first jump's end cannot release it", async () => {
    window.localStorage.clear();
    await open();
    await press("j");
    await wait(JUMP_QUIET_MS * 0.75);
    await press("k");
    await wait(JUMP_QUIET_MS * 0.5);
    fireEvent.scroll(window);
    await wait(50);
    expect(section("src/retry.ts").dataset.active).toBe("true");
  });

  test("a scroll frame scheduled before a jump never runs after it", async () => {
    window.localStorage.clear();
    await open();
    fireEvent.scroll(window);
    await press("k");
    await wait(50);
    expect(section("src/retry.ts").dataset.active).toBe("true");
  });

  test("keys still work after a click on a Viewed box, which keeps focus on the checkbox", async () => {
    window.localStorage.clear();
    await open();
    const box = within(section("src/retry.ts")).getByRole("checkbox");
    fireEvent.click(box);
    await settle();
    fireEvent.keyDown(box, { key: "j" });
    await settle();
    expect(section("hello.txt").dataset.active).toBe("true");
    fireEvent.keyDown(box, { key: "v" });
    await settle();
    expect(screen().getByText("2 of 2 viewed")).toBeTruthy();
  });

  test("a browser that refuses to store drafts says so instead of losing them quietly", async () => {
    window.localStorage.clear();
    const real = Object.getOwnPropertyDescriptor(window, "localStorage")!;
    const full = { getItem: () => null, removeItem: () => {}, setItem: () => {
      throw new DOMException("full", "QuotaExceededError");
    } };
    Object.defineProperty(window, "localStorage", { configurable: true, value: full });
    try {
      await open();
      expect(screen().queryByText(/This browser will not store drafts/)).toBeNull();
      fireEvent.click(within(section("src/retry.ts")).getByRole("button", { name: "Comment on line 2" }));
      await settle();
      fireEvent.change(screen().getByRole("textbox", { name: "Comment" }), { target: { value: "Keep three attempts." } });
      fireEvent.click(screen().getByRole("button", { name: "Add comment" }));
      await settle();
      expect(screen().getByText("This browser will not store drafts. They last until you leave the page.")).toBeTruthy();
      expect(within(section("src/retry.ts")).getByText("Keep three attempts."), "the draft stays in memory").toBeTruthy();
    } finally {
      Object.defineProperty(window, "localStorage", real);
    }
  });

  test("a paired change marks the changed word on both lines, and line numbers follow the header", async () => {
    window.localStorage.clear();
    await open();
    const marks = [...section("src/retry.ts").querySelectorAll("mark")].map((m) => m.textContent);
    expect(marks).toEqual(["3", "5"]);
    expect(within(section("src/retry.ts")).getByRole("button", { name: "Comment on removed line 2" })).toBeTruthy();
    expect(within(section("src/retry.ts")).getByRole("button", { name: "Comment on line 3" }).textContent).toBe("33");
  });

  test("N jumps to the next file with a draft, wrapping around, and does nothing without drafts", async () => {
    window.localStorage.clear();
    await open();
    await press("n");
    expect(section("src/retry.ts").dataset.active, "no drafts, so N stays put").toBe("true");
    fireEvent.click(within(section("src/retry.ts")).getByRole("button", { name: "Comment on line 2" }));
    await settle();
    fireEvent.change(screen().getByRole("textbox", { name: "Comment" }), { target: { value: "Keep three attempts." } });
    fireEvent.click(screen().getByRole("button", { name: "Add comment" }));
    await settle();
    await press("j");
    expect(section("hello.txt").dataset.active).toBe("true");
    await press("n");
    expect(section("src/retry.ts").dataset.active, "past the last draft, N wraps to the first").toBe("true");
  });

  test("[ and ] are left to the sidebar toggle and do not move between files", async () => {
    window.localStorage.clear();
    await open();
    await press("]");
    expect(section("src/retry.ts").dataset.active).toBe("true");
    await press("j");
    await press("[");
    expect(section("hello.txt").dataset.active).toBe("true");
  });

  test("on a narrow page Escape closes only the tree drawer, and a window listener added earlier sees the press as handled", async () => {
    window.localStorage.clear();
    const real = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(private readonly report: ResizeObserverCallback) {}
      observe() {
        this.report([{ contentRect: { width: 600 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    };
    const outer: boolean[] = [];
    const panelEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") outer.push(event.defaultPrevented);
    };
    window.addEventListener("keydown", panelEscape);
    try {
      await open();
      expect(screen().queryByRole("navigation", { name: "Changed files" }), "a narrow review starts with the drawer closed").toBeNull();
      fireEvent.click(screen().getByRole("button", { name: "Show file tree" }));
      await settle();
      expect(tree()).toBeTruthy();
      await press("Escape");
      expect(screen().queryByRole("navigation", { name: "Changed files" })).toBeNull();
      await press("Escape");
      expect(outer, "the drawer's Escape is handled, a later one with the drawer shut is not").toEqual([true, false]);
    } finally {
      window.removeEventListener("keydown", panelEscape);
      globalThis.ResizeObserver = real;
    }
  });

  test("code is coloured by its tokens and a text file stays plain, word marks included", async () => {
    window.localStorage.clear();
    await open();
    const keyword = [...section("src/retry.ts").querySelectorAll(".text-syntax-keyword")].map((e) => e.textContent);
    expect(keyword).toContain("export");
    expect([...section("src/retry.ts").querySelectorAll("mark .text-syntax-number")].map((e) => e.textContent), "a changed number keeps its colour inside the word mark").toEqual(["3", "5"]);
    expect(section("hello.txt").querySelector('[class*="text-syntax-"]')).toBeNull();
  });

  test("a comment on a line becomes a draft that survives a remount", async () => {
    window.localStorage.clear();
    const first = await open();
    fireEvent.click(within(section("src/retry.ts")).getByRole("button", { name: "Comment on line 2" }));
    await settle();
    fireEvent.change(screen().getByRole("textbox", { name: "Comment" }), { target: { value: "Keep three attempts." } });
    fireEvent.click(screen().getByRole("button", { name: "Add comment" }));
    await settle();
    expect(within(section("src/retry.ts")).getByText("Keep three attempts.")).toBeTruthy();
    expect(within(tree()).getByLabelText("1 comment")).toBeTruthy();
    const stored = JSON.parse(window.localStorage.getItem(draftsKey(JOB, BASE)) ?? "[]");
    expect(stored).toMatchObject([{ anchor: { path: "src/retry.ts", side: "new", line: 2 }, code: "  attempts: 5,", body: "Keep three attempts." }]);
    first.unmount();

    await open();
    expect(within(section("src/retry.ts")).getByText("Keep three attempts."), "the draft came back from storage").toBeTruthy();
    fireEvent.click(within(section("src/retry.ts")).getByRole("button", { name: "Delete comment on src/retry.ts:2" }));
    await settle();
    expect(window.localStorage.getItem(draftsKey(JOB, BASE)), "the last draft deleted clears the key").toBeNull();
  });
});

const ME = { actor: ActorId.parse("user:me"), role: "owner" as const };
const DRAFTS = [{ id: "d1", anchor: { path: "src/retry.ts", side: "new" as const, line: 2 }, code: "  attempts: 5,", body: "Keep three attempts." }];

function form(view: JobView, drafts: Draft[] = DRAFTS, gone: ReadonlySet<string> = new Set()) {
  render(
    <MeProvider me={ME}>
      <ReviewForm job={JOB} drafts={drafts} gone={gone} offer={reviewOfferOf(view, jobActions(actsOf(view), ME))} onJump={() => {}} onDelete={() => {}} onSent={() => {}} />
    </MeProvider>,
  );
  return screen().getByRole("form", { name: "Finish your review" }) as HTMLFormElement;
}

describe("the review form", () => {
  test("sends the composed review through the message route, summary first, and counts it against the limit", async () => {
    const element = form(EMPTY_VIEW);
    fireEvent.change(within(element).getByRole("textbox", { name: "Review summary" }), { target: { value: "Close, one fix." } });
    await settle();
    const text = (element.elements.namedItem("text") as HTMLInputElement).value;
    expect(text).toBe(composeReview("Close, one fix.", DRAFTS).text);
    expect(text.startsWith("Close, one fix.\n\nComments on the diff:\n\nsrc/retry.ts:2\n> attempts: 5,\nKeep three attempts.")).toBe(true);
    expect((element.elements.namedItem("action") as HTMLInputElement).value).toBe("message");
    expect(within(element).getByText(`${text.length} / 4,000 characters`)).toBeTruthy();
    expect((within(element).getByRole("button", { name: "Request changes" }) as HTMLButtonElement).disabled).toBe(false);
    expect(within(element).getByText("The agent gets this in its current turn.")).toBeTruthy();
  });

  test("a draft whose line left the diff is flagged and left out of the message, and a send names only the drafts it carried", () => {
    const old: Draft = { id: "old", anchor: { path: "src/retry.ts", side: "new", line: 40 }, code: "  backoff: 2,", body: "Cap the backoff." };
    const element = form(EMPTY_VIEW, [old, ...DRAFTS], new Set(["old"]));
    const items = within(within(element).getByRole("list", { name: "Comments" })).getAllByRole("listitem");
    expect(items.map((item) => item.textContent?.includes("Line no longer in the diff"))).toEqual([true, false]);
    const text = (element.elements.namedItem("text") as HTMLInputElement).value;
    expect(text).toBe(composeReview("", DRAFTS).text);
    expect([...element.querySelectorAll<HTMLInputElement>('input[name="sentDraft"]')].map((input) => JSON.parse(input.value))).toEqual([{ id: "d1", body: "Keep three attempts." }]);
  });

  test("on a job waiting on its question, Request changes is off and says why, and no Merge is offered", () => {
    const element = form({ ...EMPTY_VIEW, stage: "waiting" });
    expect((within(element).getByRole("button", { name: "Request changes" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(element).getByText("The job is waiting on its question. Answer it first.")).toBeTruthy();
    expect(screen().queryByRole("button", { name: "Merge" })).toBeNull();
  });

  test("an open PR with a clear decision offers Merge at the decided head", () => {
    const headSha = "c".repeat(40);
    form({ ...EMPTY_VIEW, stage: "pr", merge: { ...EMPTY_VIEW.merge, prState: "open", decision: { headSha, outcome: "would_merge", blockers: [], reasons: [] } } });
    expect(screen().getByRole("button", { name: "Merge" })).toBeTruthy();
    expect(screen().getByText("ccccccc")).toBeTruthy();
  });
});
