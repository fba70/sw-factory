import { expect, test } from "@factory/testing/test";
import { failedToneOf, STAGE_META } from "./stage-meta";

test("the Failed group and column turn neutral only when every job in them was stopped and all of them are shown", () => {
  expect(failedToneOf([true, true])).toBe("text-muted-foreground");
  expect(failedToneOf([true, false])).toBe(STAGE_META.failed.tone);
  expect(failedToneOf([true], 2), "a stopped job on this page, a failure on another").toBe(STAGE_META.failed.tone);
  expect(failedToneOf([])).toBe(STAGE_META.failed.tone);
});
