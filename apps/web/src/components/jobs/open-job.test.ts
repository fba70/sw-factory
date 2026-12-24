import { JobId } from "@factory/core";
import { expect, test } from "@factory/testing/test";
import { markedOpened, openedHere, openJobReducer, openJobStart, panelEntryState, shownJob, type OpenJobEvent } from "./open-job";

const A = JobId.parse("dashboard:a");
const B = JobId.parse("dashboard:b");
const C = JobId.parse("dashboard:c");
const q = (job: JobId | null, extra = "") => `${extra}${job ? `job=${encodeURIComponent(job)}` : ""}`;
const run = (events: OpenJobEvent[], start: JobId | null = null) => events.reduce(openJobReducer, openJobStart(start));

test("a write leads until the router shows it, and quick writes show the newest while older ones catch up", () => {
  let state = run([{ type: "write", write: { search: q(A), job: A } }, { type: "write", write: { search: q(B), job: B } }]);
  expect(shownJob(state, null)).toBe(B);
  state = openJobReducer(state, { type: "url", search: q(A), job: A });
  expect(shownJob(state, A), "the router catching up with an older write keeps the newest").toBe(B);
  state = openJobReducer(state, { type: "url", search: q(B), job: B });
  expect(state.writes).toEqual([]);
  expect(shownJob(state, B)).toBe(B);
});

test("a navigation the workspace did not write wins over a pending write and lands on its job", () => {
  const before = run([{ type: "write", write: { search: q(A), job: A } }]);
  const after = openJobReducer(before, { type: "url", search: q(C, "stage=failed&"), job: C });
  expect(shownJob(after, C), "a filter link that keeps another job").toBe(C);
  expect(after.landed).toEqual({ job: C });
  const dropped = openJobReducer(before, { type: "url", search: "stage=failed", job: null });
  expect(shownJob(dropped, null), "a link that drops the job closes the panel").toBeNull();
});

test("closing is a write too, and Back lands on the URL's job", () => {
  const closed = run([{ type: "write", write: { search: "", job: null } }], A);
  expect(shownJob(closed, A), "closed before the router catches up").toBeNull();
  const back = openJobReducer(closed, { type: "popstate", job: B });
  expect(shownJob(back, B)).toBe(B);
  expect(back.landed).toEqual({ job: B });
});

test("only a person's open marks a history entry; a walk keeps the entry's mark, and closing drops it", () => {
  const next = { __NA: true };
  expect(openedHere(panelEntryState(A, "person", null)), "a click or Enter marks it").toBe(true);
  expect(openedHere(panelEntryState(B, "walk", null)), "J/K on a panel a link opened leaves it unmarked").toBe(false);
  expect(openedHere(panelEntryState(B, "walk", panelEntryState(A, "person", null))), "J/K after a person's open keeps the mark").toBe(true);
  expect(panelEntryState(null, "person", markedOpened(null)), "closing drops it").toBeNull();
  expect(markedOpened(next), "F marks the entry and keeps Next's keys").toMatchObject(next);
  expect(openedHere(markedOpened(next))).toBe(true);
});
