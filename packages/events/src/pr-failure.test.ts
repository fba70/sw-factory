import { describe, expect, test } from "@factory/testing/test";
import { prFailureQuestion } from "./factory";

const sha = "0123456789abcdef0123456789abcdef01234567";

describe("prFailureQuestion", () => {
  test("a scratch workspace asks in two short sentences with a short sha", () => {
    expect(prFailureQuestion("scratch_workspace", "base 0123456 lives only in the sandbox")).toBe("No PR: the workspace has no GitHub remote (base 0123456 lives only in the sandbox). There is no branch to open a PR from.");
  });

  test("a detail stored with a full sha shows only its first seven characters", () => {
    const question = prFailureQuestion("scratch_workspace", `the base ${sha} exists only in the sandbox`);
    expect(question).toContain("the base 0123456 exists");
    expect(question).not.toContain(sha);
  });

  test("a retriable failure asks nothing", () => {
    expect(prFailureQuestion("open_failed", "GitHub returned 502")).toBeNull();
  });
});
