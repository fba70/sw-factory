import { expect, test } from "@factory/testing/test";
import { errorText, transportCode } from "./network-error";

const coded = (message: string, code: string) => Object.assign(new Error(message), { code });
const fetchFailed = (cause: Error) => new TypeError("fetch failed", { cause });

test.each([
  ["a refused connection", fetchFailed(coded("connect ECONNREFUSED 127.0.0.1:1", "ECONNREFUSED")), "ECONNREFUSED", "fetch failed: connect ECONNREFUSED 127.0.0.1:1"],
  ["several addresses that all refused", fetchFailed(coded("", "ECONNREFUSED")), "ECONNREFUSED", "fetch failed: ECONNREFUSED"],
  ["a code on the error itself", coded("socket hang up", "ECONNRESET"), "ECONNRESET", "socket hang up"],
  ["a code bug", new TypeError("x is undefined"), null, "x is undefined"],
  ["a wrapped database error", new Error("Failed query", { cause: coded("duplicate key", "23505") }), null, "Failed query"],
] as const)("%s", (_case, error, code, text) => {
  expect(transportCode(error)).toBe(code);
  expect(errorText(error)).toBe(text);
});

test("a thrown string is its own text", () => {
  expect(errorText("boom")).toBe("boom");
});
