import { expect, test } from "@factory/testing/test";
import { linearUnreachedDetail, linearUnreachedError } from "./connection";

test("an unreached detail gives back the runtime's error, and any other failure gives null", () => {
  expect(linearUnreachedError(linearUnreachedDetail("ECONNREFUSED: Unable to connect (port 1)"))).toBe("ECONNREFUSED: Unable to connect (port 1)");
  expect(linearUnreachedError("Linear refused the API key: invalid")).toBeNull();
});
