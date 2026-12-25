import { expect, test } from "@factory/testing/test";
import { hasBearer } from "./bearer";

const SECRET = "a-secret-of-enough-length";
const sent = (authorization?: string) => new Headers(authorization === undefined ? {} : { authorization });

test("only the exact secret opens the route", () => {
  expect(hasBearer(sent(`Bearer ${SECRET}`), SECRET)).toBe(true);
  for (const header of [undefined, "", SECRET, `Bearer ${SECRET}x`, `bearer ${SECRET}`, "Bearer "]) expect(hasBearer(sent(header), SECRET)).toBe(false);
});

test("an unset or short secret opens the route for nobody", () => {
  for (const secret of [undefined, "", "short"]) expect(hasBearer(sent(`Bearer ${secret ?? ""}`), secret)).toBe(false);
});
