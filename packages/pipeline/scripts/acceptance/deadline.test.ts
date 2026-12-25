import { expect, test } from "@factory/testing/test";
import { stepDeadline } from "./deadline";

test("a step waits for its own within unless the run ends first", () => {
  expect(stepDeadline(1_000, 500, 10_000)).toBe(1_500);
  expect(stepDeadline(1_000, 50_000, 10_000)).toBe(10_000);
  expect(stepDeadline(1_000, null, 10_000)).toBe(10_000);
});
