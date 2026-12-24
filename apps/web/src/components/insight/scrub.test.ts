import { expect, test } from "@factory/testing/test";
import { NO_SCRUB, type Scrub, type ScrubEvent, scrubReducer } from "./scrub";

const run = (...events: ScrubEvent[]): Scrub => events.reduce(scrubReducer, NO_SCRUB);

test("a touch tap keeps its bucket after the finger leaves, until another tap or a clear", () => {
  expect(run({ type: "point", index: 3, pointerType: "touch" }, { type: "leave" })).toEqual({ index: 3, pinned: true });
  expect(run({ type: "point", index: 3, pointerType: "touch" }, { type: "leave" }, { type: "point", index: 5, pointerType: "touch" }, { type: "leave" })).toEqual({ index: 5, pinned: true });
  expect(run({ type: "point", index: 3, pointerType: "touch" }, { type: "leave" }, { type: "clear" }), "a tap outside clears").toEqual(NO_SCRUB);
});

test("a mouse or pen holds a bucket only while it hovers, and a click selects without a move", () => {
  expect(run({ type: "point", index: 2, pointerType: "mouse" })).toEqual({ index: 2, pinned: false });
  expect(run({ type: "point", index: 2, pointerType: "mouse" }, { type: "leave" })).toEqual(NO_SCRUB);
  expect(run({ type: "point", index: 2, pointerType: "pen" }, { type: "leave" })).toEqual(NO_SCRUB);
  expect(run({ type: "point", index: 2, pointerType: "touch" }, { type: "point", index: 4, pointerType: "mouse" }, { type: "leave" }), "a mouse unpins a touch").toEqual(NO_SCRUB);
});

test("the arrow keys move the bucket without pinning it", () => {
  expect(run({ type: "point", index: 1, pointerType: "touch" }, { type: "key", index: 2 }, { type: "leave" })).toEqual(NO_SCRUB);
});
